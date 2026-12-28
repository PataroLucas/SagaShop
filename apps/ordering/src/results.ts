import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Envelope, MessageType } from '@shop/contracts'
import { Conflict, receive, type Connection } from '@shop/service-io'
import { compatible, stockSafe, type Fact } from './evidence.js'
import { compensate, forward, lock, notice, send, transition, type Workflow } from './workflow.js'

function operation(w: Workflow, type: MessageType) {
  switch (type) {
    case 'StockReserved': case 'StockRejected': case 'StockExpired': return w.reserve_op
    case 'PaymentApproved': case 'PaymentDeclined': return w.charge_op
    case 'StockCommitted': case 'StockCommitRejected': return w.commit_op
    case 'StockUndone': return w.undo_op
    case 'PaymentReversed': return w.reverse_op
    default: return null
  }
}

// decode has already projected known v1 fields. Preserve optional-field presence.
function semanticFields(w: Workflow, message: Envelope) {
  const { type, opId, producer } = message
  if (operation(w, type) !== opId) throw new Conflict('unissued_operation')
  const fields = { ...message.payload }
  for (const key of ['reserveOpId', 'decisionId']) {
    if (typeof fields[key] === 'string') fields[key] = fields[key].toLowerCase()
  }
  for (const key of ['expiredAt', 'heldUntil']) {
    if (typeof fields[key] === 'string') fields[key] = fields[key].replace(/(\.\d*?)0+Z$/, '$1Z').replace('.Z', 'Z')
  }
  if (producer === 'payment') {
    if (fields.amountCents !== Number(w.total_cents) || fields.currency !== 'BRL') throw new Conflict('wrong_money')
    if (fields.effect === 'REFUNDED' && !w.charge_op) throw new Conflict('unissued_charge')
  } else {
    if (fields.lineDigest !== w.lineDigest) throw new Conflict('line_digest')
    if (type === 'StockCommitted' && fields.reserveOpId !== w.reserve_op) throw new Conflict('reserve_reference')
    if (type === 'StockCommitRejected' && fields.reason === 'ABSENT') throw new Conflict('missing_hold')
    if (fields.effect === 'RESTOCKED' && !w.commit_op) throw new Conflict('unissued_commit')
    if (fields.priorState === 'ABSENT' && (w.charge_op || w.commit_op)) throw new Conflict('missing_hold')
  }
  return fields
}

type Observation = { op_id: string, family: string, result_type: MessageType, semantic_fields: Record<string, unknown> }
async function observe(client: Connection, w: Workflow, message: Envelope) {
  const { type, opId, messageId } = message
  const fields = semanticFields(w, message)
  const family = type === 'StockExpired' ? 'EXPIRY' : 'REPLY'
  const { rows } = await client.query<Observation>(`
    SELECT op_id, family, result_type, semantic_fields FROM ordering.observations WHERE order_id=$1`, [w.id])
  // An operation ID alone cannot replace a missing decision after a partial restore.
  if (type === 'PaymentApproved' || type === 'StockCommitted') {
    const held = rows.some(row => row.op_id === w.reserve_op && row.result_type === 'StockReserved' &&
      row.semantic_fields.lineDigest === w.lineDigest)
    if (!held) throw new Conflict('missing_reservation_evidence')
  }
  if (type === 'StockCommitted') {
    const approved = rows.some(row => row.op_id === w.charge_op && row.result_type === 'PaymentApproved' &&
      row.semantic_fields.amountCents === Number(w.total_cents) && row.semantic_fields.currency === 'BRL' &&
      typeof row.semantic_fields.decisionId === 'string')
    if (!approved) throw new Conflict('missing_approval_evidence')
  }
  const prior = rows.find(row => row.op_id === opId && row.family === family)
  if (prior) {
    if (prior.result_type !== type || !isDeepStrictEqual(prior.semantic_fields, fields)) throw new Conflict('changed_result')
    return
  }
  const facts: Fact[] = rows.map(row => ({ ...row.semantic_fields, type: row.result_type }))
  facts.push({ ...fields, type })
  if (!compatible(facts)) throw new Conflict('contradictory_result')
  await client.query(`INSERT INTO ordering.observations
    (order_id, op_id, family, result_type, semantic_fields, first_message_id) VALUES ($1,$2,$3,$4,$5,$6)`,
  [w.id, opId, family, type, fields, messageId])
  return facts
}

async function reconcile(client: Connection, w: Workflow, facts: Fact[]) {
  const reversal = facts.find(f => f.type === 'PaymentReversed')
  const stock = stockSafe(facts)
  if (stock !== w.stock_safe || Boolean(reversal) !== w.payment_safe) {
    await client.query('UPDATE ordering.sagas SET stock_safe=$2, payment_safe=$3 WHERE order_id=$1',
      [w.id, stock, Boolean(reversal)])
    if (!w.payment_safe && reversal?.effect === 'REFUNDED') await notice(client, w, 'REFUNDED')
  }
  if (stock && reversal && w.target && !w.review_required) {
    await transition(client, w, w.target)
    if (w.target === 'CANCELLED') await notice(client, w, 'ORDER_CANCELLED')
  }
}

const failures: Partial<Record<MessageType, Parameters<typeof compensate>[2]>> = {
  StockRejected: 'STOCK_REJECTED', StockExpired: 'STOCK_EXPIRED',
  StockCommitRejected: 'STOCK_COMMIT_REJECTED', PaymentDeclined: 'PAYMENT_DECLINED',
} as const

async function result(client: Connection, message: Envelope) {
  const w = await lock(client, message.orderId, message.messageId)
  if (!w) throw new Conflict('unknown_order')
  let facts: Fact[] | undefined
  try {
    facts = await observe(client, w, message)
  } catch (error) {
    // Observation conflicts precede all business writes. Keep the order locked
    // until the review flag and quarantine record have both been persisted.
    if (error instanceof Conflict) return error
    throw error
  }
  if (forward(w) && w.expired) return compensate(client, w, 'DEADLINE')
  if (!facts) return
  if (w.state === 'COMPENSATING') return reconcile(client, w, facts)
  if (!forward(w)) return
  const type = message.type
  const failure = failures[type]
  if (failure) return compensate(client, w, failure)
  if (w.review_required) return
  if (w.state === 'RESERVING' && type === 'StockReserved') {
    const charge = randomUUID()
    await transition(client, w, 'AUTHORIZING')
    await client.query('UPDATE ordering.sagas SET charge_op=$2 WHERE order_id=$1', [w.id, charge])
    await send(client, w, 'AuthorizePayment', charge)
  } else if (w.state === 'AUTHORIZING' && type === 'PaymentApproved') {
    const commit = randomUUID()
    await transition(client, w, 'COMMITTING')
    await client.query('UPDATE ordering.sagas SET commit_op=$2 WHERE order_id=$1', [w.id, commit])
    await send(client, w, 'CommitStock', commit)
  } else if (w.state === 'COMMITTING' && type === 'StockCommitted') {
    await transition(client, w, 'CONFIRMED')
    await notice(client, w, 'PAYMENT_CONFIRMED')
    await notice(client, w, 'ORDER_CONFIRMED')
  }
}

async function incident(client: Connection, message: Envelope, reason: string) {
  const w = await lock(client, message.orderId, message.messageId)
  if (!w) return
  await client.query('UPDATE ordering.sagas SET review_required=true WHERE order_id=$1', [w.id])
  if (forward(w) && w.expired) await compensate(client, w, 'DEADLINE')
  else if (w.state === 'COMMITTING' && reason === 'missing_hold') await compensate(client, w, 'STOCK_COMMIT_REJECTED')
}

export const handle = receive('ordering', result, { incident })
