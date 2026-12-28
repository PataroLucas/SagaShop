import { createHash, randomUUID } from 'node:crypto'
import { decode, type Delivery, type Envelope, type MessageType } from '@shop/contracts'
import { enqueue, Failure, type Connection, type Database } from '@shop/service-io'
import { decision, lockStock, move, transition, type Guard } from './movements.js'

const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest()
class Conflict extends Error {}
type Reply = { result_type: MessageType, result_payload: Record<string, unknown>, decided_at: Date }
type Outcome = Reply & { op_id: string, fingerprint: Buffer }

async function reserve(client: Connection, command: Envelope, guard: Guard): Promise<Reply> {
  const { orderId, opId, payload } = command
  const { lineDigest } = payload
  if (guard.state === 'UNDONE') {
    const { at } = await decision(client, orderId)
    return { result_type: 'StockRejected', result_payload: { lineDigest, reason: 'FENCED' }, decided_at: at }
  }
  if (guard.state !== 'PENDING') throw new Conflict('missing_reserve_outcome')
  const lines = payload.lines as Array<{ sku: string, qty: number }>
  await client.query(`
    INSERT INTO inventory.reservation_lines (order_id, sku, qty)
    SELECT $1, sku, qty FROM jsonb_to_recordset($2::jsonb) AS l(sku text, qty smallint)`,
  [orderId, JSON.stringify(lines)])
  const locked = await lockStock(client, orderId)
  const { at } = await decision(client, orderId)
  if (locked.length !== lines.length || locked.some(row => !row.enough)) {
    await transition(client, orderId, 'REJECTED', at, opId)
    return { result_type: 'StockRejected', result_payload: { lineDigest, reason: 'SHORTAGE' }, decided_at: at }
  }
  await move(client, orderId, 'HOLD', at)
  await transition(client, orderId, 'HELD', at, opId)
  const heldUntil = new Date(at.getTime() + 60_000).toISOString()
  return { result_type: 'StockReserved', result_payload: { lineDigest, heldUntil }, decided_at: at }
}

async function undo(client: Connection, guard: Guard, created: boolean): Promise<Reply> {
  const { order_id: orderId, line_digest: lineDigest, state } = guard
  const priorState = created ? 'ABSENT' : state
  const effect = state === 'HELD' ? 'RELEASED' : state === 'COMMITTED' ? 'RESTOCKED' : 'NONE'
  if (effect !== 'NONE') await lockStock(client, orderId)
  const { at } = await decision(client, orderId)
  if (effect !== 'NONE') await move(client, orderId, effect === 'RELEASED' ? 'RELEASE' : 'RESTOCK', at)
  await transition(client, orderId, 'UNDONE', at)
  return { result_type: 'StockUndone', result_payload: { lineDigest, effect, priorState }, decided_at: at }
}

async function commit(client: Connection, guard: Guard, reference: string, causationId: string): Promise<Reply> {
  const { order_id: orderId, line_digest: lineDigest, state } = guard
  if (guard.reserve_op && guard.reserve_op !== reference) throw new Conflict('wrong_reserve_reference')
  if (state === 'HELD') await lockStock(client, orderId)
  const { at, expired } = await decision(client, orderId)
  if (state === 'HELD' && !expired) {
    await move(client, orderId, 'COMMIT', at)
    await transition(client, orderId, 'COMMITTED', at)
    return { result_type: 'StockCommitted', result_payload: { lineDigest, reserveOpId: reference }, decided_at: at }
  }
  if (state === 'HELD') await expire(client, guard, at, causationId)
  if (state === 'PENDING') await transition(client, orderId, 'UNDONE', at)
  const reason = state === 'PENDING' ? 'ABSENT' : state === 'EXPIRED' || state === 'HELD' ? 'EXPIRED' : 'FENCED'
  return { result_type: 'StockCommitRejected', result_payload: { lineDigest, reason }, decided_at: at }
}

async function expire(client: Connection, guard: Guard, at: Date, causationId: string) {
  const { order_id: orderId, line_digest: lineDigest, reserve_op: opId } = guard
  if (!opId) throw Error('Missing reserve operation')
  await move(client, orderId, 'RELEASE', at)
  await transition(client, orderId, 'EXPIRED', at)
  await enqueue(client, 'inventory', { orderId, opId, causationId, type: 'StockExpired',
    payload: { lineDigest, expiredAt: at.toISOString() } }, at)
}

async function processCommand(client: Connection, command: Envelope) {
  const { orderId, type, opId, payload } = command
  const created = await client.query(`
    INSERT INTO inventory.reservations (order_id, line_digest, state)
    VALUES ($1, $2, 'PENDING') ON CONFLICT (order_id) DO NOTHING`, [orderId, payload.lineDigest])
  const { rows: [guard] } = await client.query<Guard>(`
    SELECT order_id, state, line_digest, reserve_op FROM inventory.reservations WHERE order_id = $1 FOR UPDATE`, [orderId])
  if (!guard || guard.line_digest !== payload.lineDigest) throw new Conflict('line_digest')
  // Read outcomes in a new statement AFTER the lock. A competing transaction may just have committed.
  const reference = type === 'CommitStock' ? String(payload.reserveOpId).toLowerCase() : null
  const fingerprint = hash(JSON.stringify([orderId, type, guard.line_digest, reference]))
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 41))', [opId])
  const { rows } = await client.query<Outcome>(`
    SELECT op_id, fingerprint, result_type, result_payload, decided_at FROM inventory.outcomes
    WHERE (order_id = $1 AND verb = $2) OR op_id = $3`, [orderId, type, opId])
  let reply: Reply
  if (rows[0]) {
    if (rows.length !== 1 || rows[0].op_id !== opId || !rows[0].fingerprint.equals(fingerprint)) {
      throw new Conflict('operation_reuse')
    }
    reply = rows[0]
  } else {
    if (type === 'ReserveStock') reply = await reserve(client, command, guard)
    else if (type === 'UndoStock') reply = await undo(client, guard, created.rowCount === 1)
    else if (type === 'CommitStock' && reference) reply = await commit(client, guard, reference, command.messageId)
    else throw new Conflict('unsupported_command')
    await client.query(`
      INSERT INTO inventory.outcomes (order_id, verb, op_id, fingerprint, result_type, result_payload, decided_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orderId, type, opId, fingerprint, reply.result_type, reply.result_payload, reply.decided_at])
  }
  await enqueue(client, 'inventory', { orderId, opId, type: reply.result_type, payload: reply.result_payload,
    causationId: command.messageId }, reply.decided_at)
}

function clearFailures(client: Connection, messageId: string) {
  return client.query("DELETE FROM inventory.delivery_failures WHERE consumer = 'inventory.in' AND message_id = $1",
    [messageId])
}

function isolatedFailure(error: unknown) {
  if (!(error instanceof Error) || error instanceof Failure) return false
  // Count only data, constraint and explicit handler failures. Connection loss, SQL
  // permissions, lock contention and uncertain commits must remain retryable.
  if ('code' in error) return typeof error.code === 'string' && /^(22|23|P0001)/.test(error.code)
  return ['Incomplete stock movement', 'Missing reservation', 'Missing reserve operation',
    'Invalid outbox intent'].includes(error.message)
}

async function recordFailure(db: Database, command: Envelope | null, digest: Buffer, error: unknown) {
  const fault = error instanceof Conflict ? error.message : null
  if (!fault && (!command || !isolatedFailure(error))) throw error
  const parked = await db.transaction(async client => {
    const id = command?.messageId
    if (id && !fault) {
      const { rows: [failure] } = await client.query<{ count: number }>(`
        INSERT INTO inventory.delivery_failures AS f (consumer, message_id, count, last_error_class, last_at)
        VALUES ('inventory.in', $1, 1, 'handler', clock_timestamp())
        ON CONFLICT (consumer, message_id) DO UPDATE SET count = f.count + 1, last_at = clock_timestamp()
        RETURNING count`, [id])
      if (!failure || failure.count < 5) return false
    }
    if (id) {
      await client.query(`INSERT INTO inventory.inbox (consumer, message_id, fingerprint)
        VALUES ('inventory.in', $1, $2) ON CONFLICT DO NOTHING`, [id, digest])
      await clearFailures(client, id)
    }
    await client.query(`
      INSERT INTO inventory.quarantine (source, message_id, digest, reason)
      VALUES ('inventory.in', $1, $2, $3)`, [id ?? null, digest, fault ?? 'handler_failed'])
    return true
  }, 'handler')
  if (!parked) throw error
  return 'quarantined'
}

export async function handle(db: Database, delivery: Delivery) {
  const fingerprint = hash(delivery.body)
  const command = decode(delivery)
  try {
    if (!command || delivery.queue !== 'inventory.in') throw new Conflict('invalid_delivery')
    const message = { ...command, orderId: command.orderId.toLowerCase(), opId: command.opId.toLowerCase() }
    return await db.transaction(async client => {
      const claim = await client.query(`
        INSERT INTO inventory.inbox (consumer, message_id, fingerprint)
        VALUES ('inventory.in', $1, $2) ON CONFLICT DO NOTHING`, [message.messageId, fingerprint])
      if (!claim.rowCount) {
        const same = await client.query(`
          SELECT 1 FROM inventory.inbox WHERE consumer = 'inventory.in' AND message_id = $1 AND fingerprint = $2`,
        [message.messageId, fingerprint])
        if (!same.rowCount) throw new Conflict('message_reuse')
        return 'duplicate'
      }
      await processCommand(client, message)
      await clearFailures(client, message.messageId)
      return 'processed'
    }, 'handler')
  } catch (error) {
    return recordFailure(db, command, fingerprint, error)
  }
}

// One guarded decision per transaction. Skip busy reservations, never skip a line.
export async function sweep(db: Database) {
  let count = 0
  while (count < 32) {
    const released = await db.transaction(async client => {
      const { rows: [guard] } = await client.query<Guard>(`
        SELECT order_id, state, line_digest, reserve_op FROM inventory.reservations
        WHERE state = 'HELD' AND held_until <= statement_timestamp()
        ORDER BY held_until, order_id LIMIT 1 FOR UPDATE SKIP LOCKED`)
      if (!guard) return false
      await lockStock(client, guard.order_id)
      const { at, expired } = await decision(client, guard.order_id)
      if (!expired) return false
      await expire(client, guard, at, randomUUID())
      return true
    }, 'timer')
    if (!released) break
    count++
  }
  return count
}
