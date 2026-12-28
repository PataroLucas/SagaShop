import { createHash, randomUUID } from 'node:crypto'
import type { Envelope, MessageType } from '@shop/contracts'
import { Conflict, enqueue, receive, type Connection } from '@shop/service-io'

type Guard = { state: 'PENDING' | 'APPROVED' | 'DECLINED' | 'REVERSED', amount_cents: string, currency: string }
type Reply = { result_type: MessageType, result_payload: Record<string, unknown>, decided_at: Date }
type Saved = Reply & { op_id: string, fingerprint: Buffer }

type Approve = (orderId: string) => boolean

async function decide(approve: Approve, client: Connection, command: Envelope, guard: Guard): Promise<Reply> {
  const { orderId } = command
  const money = { amountCents: Number(guard.amount_cents), currency: guard.currency }
  const { rows: [clock] } = await client.query<{ at: Date }>('SELECT clock_timestamp() AS at')
  if (!clock) throw Error('Missing decision clock')
  const decided_at = clock.at
  if (command.type === 'ReversePayment') {
    // Refund the exact committed entry. A preventive reversal persists even without a charge.
    const refund = await client.query(`INSERT INTO payment.ledger (order_id, effect, amount_cents, currency, at)
      SELECT order_id, 'REFUND', amount_cents, currency, $2 FROM payment.ledger
      WHERE order_id = $1 AND effect = 'CHARGE'`, [orderId, decided_at])
    if ((refund.rowCount === 1) !== (guard.state === 'APPROVED')) throw new Conflict('ledger_mismatch')
    await client.query(`UPDATE payment.payments SET state = 'REVERSED', updated_at = $2
      WHERE order_id = $1`, [orderId, decided_at])
    const effect = refund.rowCount ? 'REFUNDED' : 'NONE'
    return { result_type: 'PaymentReversed', result_payload: { ...money, effect }, decided_at }
  }
  if (guard.state === 'REVERSED') {
    return { result_type: 'PaymentDeclined', result_payload: { ...money, reason: 'FENCED' }, decided_at }
  }
  if (guard.state !== 'PENDING') throw new Conflict('missing_decision')
  if (!approve(orderId)) {
    await client.query(`UPDATE payment.payments SET state = 'DECLINED', updated_at = $2
      WHERE order_id = $1`, [orderId, decided_at])
    return { result_type: 'PaymentDeclined', result_payload: { ...money, reason: 'DECLINED' }, decided_at }
  }
  const decisionId = randomUUID()
  await client.query(`INSERT INTO payment.ledger (order_id, effect, amount_cents, currency, at)
    VALUES ($1, 'CHARGE', $2, 'BRL', $3)`, [orderId, guard.amount_cents, decided_at])
  await client.query(`UPDATE payment.payments SET state = 'APPROVED', decision_id = $2, updated_at = $3
    WHERE order_id = $1`, [orderId, decisionId, decided_at])
  return { result_type: 'PaymentApproved', result_payload: { ...money, decisionId }, decided_at }
}

async function processCommand(approve: Approve, client: Connection, command: Envelope) {
  const { orderId, type, opId, payload } = command
  if (type !== 'AuthorizePayment' && type !== 'ReversePayment') throw new Conflict('unsupported_command')
  await client.query(`INSERT INTO payment.payments (order_id, amount_cents, currency, state)
    VALUES ($1, $2, $3, 'PENDING') ON CONFLICT (order_id) DO NOTHING`, [orderId, payload.amountCents, payload.currency])
  const { rows: [guard] } = await client.query<Guard>(`
    SELECT amount_cents, currency, state FROM payment.payments WHERE order_id = $1 FOR UPDATE`, [orderId])
  if (!guard || Number(guard.amount_cents) !== payload.amountCents || guard.currency !== payload.currency) {
    throw new Conflict('wrong_money')
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([orderId, type, payload.amountCents, payload.currency])).digest()
  // Serialize reuse across orders as well as competing commands on this order.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 42))', [opId])
  const { rows } = await client.query<Saved>(`
    SELECT op_id, fingerprint, result_type, result_payload, decided_at FROM payment.outcomes
    WHERE (order_id = $1 AND verb = $2) OR op_id = $3`, [orderId, type, opId])
  let reply: Reply
  if (rows[0]) {
    if (rows.length !== 1 || rows[0].op_id !== opId || !rows[0].fingerprint.equals(fingerprint)) {
      throw new Conflict('operation_reuse')
    }
    reply = rows[0]
  } else {
    reply = await decide(approve, client, command, guard)
    await client.query(`INSERT INTO payment.outcomes (order_id, verb, op_id, fingerprint, result_type, result_payload, decided_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orderId, type, opId, fingerprint, reply.result_type, reply.result_payload, reply.decided_at])
  }
  await enqueue(client, 'payment', { orderId, opId, type: reply.result_type, payload: reply.result_payload,
    causationId: command.messageId }, reply.decided_at)
}

// Injection is local to the process. No request or command field controls this decision.
export function simulator(approve: Approve) {
  return receive('payment', (client, command) => processCommand(approve, client, command))
}

export const handle = simulator(() => true)
