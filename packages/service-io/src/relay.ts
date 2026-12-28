import { createHash } from 'node:crypto'
import { decode } from '@shop/contracts'
import type { Database } from './database.js'
import type { Traces } from './traces.js'
import { schemas, type Owner } from './outbox.js'

type Lease = { traceparent?: string | null, message_id: string, op_id: string, envelope: string, route: string, lease_token: string }
type Result = 'confirmed' | 'returned' | 'nack'
export type Publish = (row: Lease) => Promise<Result>

// One outstanding publication per channel. The claim commits before any network operation.
export async function relayOne(db: Database, owner: Owner, publish: Publish, traces?: Traces) {
  const schema = schemas[owner]
  // Timer and operator reissues may have no incoming HTTP or AMQP context.
  // In that case reuse the original operation's persisted parent if available.
  const context = traces ? `, COALESCE(b.traceparent, (
    SELECT traceparent FROM ${schema}.outbox original WHERE original.op_id=b.op_id
      AND original.traceparent IS NOT NULL ORDER BY original.created_at LIMIT 1)) AS traceparent` : ''
  const { rows: [row] } = await db.run('relay', client => client.query<Lease>(`
    WITH candidate AS (
      SELECT message_id FROM ${schema}.outbox
      WHERE sent_at IS NULL AND parked_at IS NULL AND retired_at IS NULL
        AND due_at <= statement_timestamp() AND (lease_until IS NULL OR lease_until <= statement_timestamp())
      ORDER BY due_at, message_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE ${schema}.outbox b SET lease_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '15 seconds'
    FROM candidate c WHERE b.message_id = c.message_id
    RETURNING b.message_id, b.op_id, b.envelope, b.route, b.lease_token${context}`))
  if (!row) return 'idle'
  const body = Buffer.from(row.envelope)
  const message = decode({ body, exchange: owner + '.out', routingKey: row.route,
    queue: owner !== 'ordering' ? 'ordering.in' :
      ['AuthorizePayment.v1', 'ReversePayment.v1'].includes(row.route) ? 'payment.in' : 'inventory.in' })
  const active = `message_id = $1 AND lease_token = $2 AND lease_until > clock_timestamp()
    AND sent_at IS NULL AND retired_at IS NULL AND parked_at IS NULL`
  const lease = [row.message_id, row.lease_token]
  if (!message || message.messageId !== row.message_id || message.opId !== row.op_id) {
    await db.transaction(async client => {
      const changed = await client.query(`UPDATE ${schema}.outbox SET parked_at = clock_timestamp(),
        lease_token = NULL, lease_until = NULL WHERE ${active}`, lease)
      if (changed.rowCount) await client.query(`INSERT INTO ${schema}.quarantine (source, message_id, digest, reason)
        VALUES ('outbox', $1, $2, 'invalid_envelope')`, [row.message_id, createHash('sha256').update(body).digest()])
    }, 'relay')
    return 'invalid'
  }

  // A timeout or lost connection leaves the lease to expire with its original bytes intact.
  const span = traces?.start('publish', 'producer', row.traceparent)
  span?.message(message)
  let result: Result
  try {
    result = await (span ? span.run(() => publish(row)) : publish(row))
    span?.end(result, result !== 'confirmed')
  } catch (error) {
    span?.end('uncertain', true)
    throw error
  }
  const update = await db.run('relay', client => client.query<{ parked: boolean }>(`
    UPDATE ${schema}.outbox SET lease_token = NULL, lease_until = NULL,
      sent_at = CASE WHEN $3 = 'confirmed' THEN clock_timestamp() END,
      attempts = attempts + CASE WHEN $3 = 'returned' THEN 1 ELSE 0 END,
      parked_at = CASE WHEN $3 = 'returned' AND attempts = 9 THEN clock_timestamp() END,
      due_at = clock_timestamp() + (0.75 + random() / 2) * least(30, 0.25 * power(2, attempts)) * interval '1 second'
    WHERE ${active} RETURNING parked_at IS NOT NULL AS parked`, [...lease, result]))
  if (!update.rowCount) return 'stale'
  return update.rows[0]?.parked ? 'parked' : result
}
