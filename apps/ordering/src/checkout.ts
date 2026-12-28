import { createHash, randomUUID } from 'node:crypto'
import { problem, type HttpResponse } from '@shop/contracts'
import { activeSpan, enqueue, Failure, json, type Connection, type Database } from '@shop/service-io'
import { compensate, forward, lineDigest, lock } from './workflow.js'
import { minuteLimit } from './limits.js'
import type { Item } from './cart.js'

const admitLookup = minuteLimit(120)
const admitCancel = minuteLimit(30)
const admitOrder = minuteLimit(10)
const digest = (value: string) => createHash('sha256').update(value).digest()
type Stored = { traceparent?: string | null, fingerprint: Buffer, status: 202 | 409, body: object, location: string | null }

function response(status: 202 | 409, body: object, location: string | null): HttpResponse {
  if (status === 409) return { status, body, headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' } }
  if (!location) throw Error('Missing order location')
  const result = json(status, body)
  return { ...result, headers: { ...result.headers, location } }
}

export async function checkout(db: Database, subject: string, key: string, quoteId: string, traceId: string,
  admit = admitOrder) {
  admitLookup(subject)
  return keyed(db, subject, key, 'create_order', ['/v1/orders', quoteId], async client => {
    await checkBacklog(client)
    admit(subject)
    return accept(client, subject, quoteId, traceId)
  })
}

export async function cancel(db: Database, subject: string, key: string, orderId: string, traceId: string) {
  admitCancel(subject)
  const location = '/v1/orders/' + orderId
  return keyed(db, subject, key, 'cancel_order', [location + '/cancel'], async client => {
    const w = await lock(client, orderId, traceId, { subject })
    if (!w) throw new Failure('not_found')
    if (forward(w) && w.expired) {
      await compensate(client, w, 'DEADLINE')
      return problem('already_failing', traceId)
    }
    if (w.target === 'FAILED') return problem('already_failing', traceId)
    if (!w.target) await compensate(client, w, 'BUYER_CANCELLED')
    return response(202, { orderId, target: 'CANCELLED' }, location)
  }, orderId)
}

async function keyed(db: Database, subject: string, key: string, action: 'create_order' | 'cancel_order',
  input: string[], execute: (client: Connection) => Promise<HttpResponse>, orderId?: string) {
  const span = activeSpan()
  const identity = [subject, digest(key), action]
  const fingerprint = digest(JSON.stringify(['POST', ...input]))
  async function replay(client: Connection) {
    const { rows: [saved] } = await client.query<Stored>(`
      SELECT fingerprint, status, body, location${span ? ', traceparent' : ''} FROM ordering.requests
      WHERE subject = $1 AND action = $3 AND key_digest = $2`, identity)
    if (!saved) return
    if (!saved.fingerprint.equals(fingerprint)) throw new Failure('key_conflict')
    span?.replay(saved.traceparent)
    if ('orderId' in saved.body) span?.order(saved.body.orderId)
    return response(saved.status, saved.body, saved.location)
  }
  if (!orderId) {
    const saved = await db.run('lookup', replay)
    if (saved) return saved
  }

  return db.transaction(async client => {
    if (orderId) {
      const owned = await client.query('SELECT 1 FROM ordering.orders WHERE subject=$1 AND id=$2', [subject, orderId])
      if (!owned.rowCount) throw new Failure('not_found')
    }
    const claim = await client.query(`
      INSERT INTO ordering.requests (subject, action, key_digest, fingerprint${span ? ', traceparent' : ''})
      VALUES ($1, $3, $2, $4${span ? ', $5' : ''}) ON CONFLICT DO NOTHING`,
    [...identity, fingerprint, ...(span ? [span.header] : [])])
    if (!claim.rowCount) {
      const winner = await replay(client)
      if (!winner) throw new Failure('retry_later')
      return winner
    }
    const result = await execute(client)
    await client.query(`
      UPDATE ordering.requests SET status = $4, body = $5, location = $6
      WHERE subject = $1 AND action = $3 AND key_digest = $2`,
    [...identity, result.status, result.body, result.headers?.location ?? null])
    return result
  }, orderId ? 'cancel' : 'http')
}

async function checkBacklog(client: Connection) {
  // Count parked work until it is explicitly retired. Do not scan sent history.
  const { rows: [work] } = await client.query<{ full: boolean }>(`
    SELECT count(*) >= 1000 OR COALESCE(min(created_at) <= clock_timestamp() - interval '30 seconds', false) AS full
    FROM (SELECT created_at FROM ordering.outbox
      WHERE sent_at IS NULL AND retired_at IS NULL AND route IN ('ReserveStock.v1','AuthorizePayment.v1','CommitStock.v1')
      ORDER BY created_at LIMIT 1000) pending`)
  if (work?.full) throw new Failure('retry_later')
}

async function accept(client: Connection, subject: string, quoteId: string, traceId: string) {
  const { rows: [cart] } = await client.query<{ id: string, version: string }>(
    'SELECT id, version FROM ordering.carts WHERE subject = $1 FOR UPDATE', [subject])
  if (!cart) throw new Failure('not_found')
  const { rows: [quote] } = await client.query<{ cart_version: string }>(
    'SELECT cart_version FROM ordering.lock_quote($1, $2, $3)', [subject, cart.id, quoteId])
  if (!quote) throw new Failure('not_found')
  const { rows: [used] } = await client.query<{ id: string }>(`
    SELECT id FROM ordering.orders WHERE subject = $1 AND cart_id = $2 AND cart_version = $3`,
  [subject, cart.id, quote.cart_version])
  if (used) return problem('revision_consumed', traceId, { orderId: used.id })

  // Serialize the final admission check across carts. READ COMMITTED needs a separate
  // statement after the wait to see the winning intent. Replays never take this lock.
  await client.query('SELECT pg_advisory_xact_lock(41001)')
  await checkBacklog(client)
  // Sample the database clock after all decision locks. A committed 409 must have no order side effects.
  const { rows: [decision] } = await client.query<{ at: string, expired: boolean }>(`
    WITH decision AS (SELECT clock_timestamp() AS at)
    SELECT at::text, at >= expires_at AS expired FROM ordering.quotes, decision WHERE id = $1`, [quoteId])
  if (!decision || decision.expired) throw new Failure('quote_expired')
  if (cart.version !== quote.cart_version) return problem('version_conflict', traceId)
  const orderId = randomUUID()
  const opId = randomUUID()
  const { rows: [order] } = await client.query<{ created_at: Date, total_cents: string }>(`
    INSERT INTO ordering.orders (id, subject, quote_id, cart_id, cart_version, total_cents, currency,
      state, version, created_at, updated_at)
    SELECT $1, subject, id, cart_id, cart_version, total_cents, currency, 'RESERVING', 1, $4, $4
    FROM ordering.quotes WHERE id = $2 AND subject = $3
    RETURNING created_at, total_cents`, [orderId, quoteId, subject, decision.at])
  if (!order) throw new Failure('retry_later')

  const { rows } = await client.query<Item & { unit_cents: string }>(`
    WITH copied AS (
      INSERT INTO ordering.order_lines (order_id, sku, qty, title, unit_cents, offer_version)
      SELECT $1, sku, qty, title, unit_cents, offer_version FROM ordering.quote_lines WHERE quote_id = $2
      RETURNING sku, qty, unit_cents
    ) SELECT * FROM copied ORDER BY sku`, [orderId, quoteId])
  const total = rows.reduce((sum, row) => sum + BigInt(row.qty) * BigInt(row.unit_cents), 0n)
  if (total !== BigInt(order.total_cents)) throw Error('Inconsistent quote total')
  await client.query('DELETE FROM ordering.cart_lines WHERE cart_id = $1', [cart.id])
  await client.query('UPDATE ordering.carts SET version = version + 1, updated_at = clock_timestamp() WHERE id = $1', [cart.id])
  await client.query(`
    INSERT INTO ordering.sagas (order_id, reserve_op, deadline, next_check_at)
    SELECT id, $2, created_at + interval '90 seconds', created_at + interval '90 seconds'
    FROM ordering.orders WHERE id = $1`, [orderId, opId])
  await client.query(`
    INSERT INTO ordering.transitions (order_id, version, state, cause_id, at)
    SELECT id, version, state, $2, created_at FROM ordering.orders WHERE id = $1`, [orderId, traceId])
  const lines = rows.map(({ sku, qty }) => ({ sku, qty }))
  await enqueue(client, 'ordering', { orderId, opId, causationId: traceId, type: 'ReserveStock',
    payload: { lines, lineDigest: lineDigest(lines) } }, order.created_at)
  return response(202, { orderId, status: 'RESERVING' }, '/v1/orders/' + orderId)
}
