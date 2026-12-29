import { createHash } from 'node:crypto'
import { decode, type Envelope } from '@shop/contracts'
import type { Connection, Database } from './database.js'
import { activeSpan } from './traces.js'
import { retryDelivery } from './retry.js'
import { Failure } from './failure.js'
import { schemas, type Owner } from './outbox.js'
import type { Consumer } from './workers.js'

export class Conflict extends Error {}
type Handler = (client: Connection, message: Envelope) => Promise<void | Conflict>
type Options = {
  isolated?: string[]
  incident?: (client: Connection, message: Envelope, reason: string) => Promise<void>
}

function isolatedFailure(error: unknown, isolated: string[] = []) {
  if (!(error instanceof Error) || error instanceof Failure) return false
  // Only count deterministic handler failures. Outages and ambiguous commits are retryable.
  if ('code' in error) return typeof error.code === 'string' && /^(22|23|P0001)/.test(error.code)
  return error.message === 'Invalid outbox intent' || isolated.includes(error.message)
}

export function receive(owner: Owner, handle: Handler, options: Options = {}): Consumer {
  const schema = schemas[owner]
  const queue = owner + '.in'
  const clear = (client: Connection, id: string) =>
    client.query(`DELETE FROM ${schema}.delivery_failures WHERE consumer = $1 AND message_id = $2`, [queue, id])

  async function quarantine(client: Connection, message: Envelope | null, digest: Buffer, reason: string) {
    if (message) {
      await options.incident?.(client, message, reason)
      await clear(client, message.messageId)
    }
    await client.query(`INSERT INTO ${schema}.quarantine (source, message_id, digest, reason)
      VALUES ($1, $2, $3, $4)`, [queue, message?.messageId ?? null, digest, reason])
    return 'quarantined'
  }

  async function claim(client: Connection, id: string, digest: Buffer) {
    const result = await client.query(`INSERT INTO ${schema}.inbox (consumer, message_id, fingerprint)
      VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [queue, id, digest])
    if (result.rowCount) return 'new'
    const same = await client.query(`SELECT 1 FROM ${schema}.inbox
      WHERE consumer = $1 AND message_id = $2 AND fingerprint = $3`, [queue, id, digest])
    return same.rowCount ? 'duplicate' : 'conflict'
  }

  async function failed(db: Database, message: Envelope, digest: Buffer, error: unknown) {
    if (!isolatedFailure(error, options.isolated)) throw error
    const parked = await db.transaction(async client => {
      const { rows: [failure] } = await client.query<{ count: number }>(`
        INSERT INTO ${schema}.delivery_failures AS f (consumer, message_id, count, last_error_class, last_at)
        VALUES ($1, $2, 1, 'handler', clock_timestamp())
        ON CONFLICT (consumer, message_id) DO UPDATE SET count = f.count + 1, last_at = clock_timestamp()
        RETURNING count`, [queue, message.messageId])
      if (!failure || failure.count < 5) return
      const status = await claim(client, message.messageId, digest)
      if (status === 'duplicate') {
        await clear(client, message.messageId)
        return status
      }
      return quarantine(client, message, digest, status === 'new' ? 'handler_failed' : 'message_reuse')
    }, 'handler')
    if (!parked) throw error
    return parked
  }

  return async (db, delivery) => {
    const digest = createHash('sha256').update(delivery.body).digest()
    const decoded = decode(delivery)
    if (!decoded || delivery.queue !== queue) {
      return db.transaction(client => quarantine(client, null, digest, 'invalid_delivery'), 'handler')
    }
    activeSpan()?.message(decoded)
    const message = { ...decoded, orderId: decoded.orderId.toLowerCase(), opId: decoded.opId.toLowerCase() }
    try {
      return await retryDelivery(() => db.transaction(async client => {
        const status = await claim(client, message.messageId, digest)
        if (status === 'duplicate') return status
        if (status === 'conflict') return quarantine(client, message, digest, 'message_reuse')
        // Retain the inbox claim but undo any tentative domain writes on a protocol violation.
        await client.query('SAVEPOINT decision')
        try {
          // A read-only validation can return a conflict to keep its row locks
          // through incident recording. Throwing discards tentative writes.
          const rejected = await handle(client, message)
          if (rejected) return quarantine(client, message, digest, rejected.message)
        } catch (error) {
          if (!(error instanceof Conflict)) throw error
          await client.query('ROLLBACK TO decision')
          return quarantine(client, message, digest, error.message)
        }
        await clear(client, message.messageId)
        return 'processed'
      }, 'handler'), () => db.metrics?.event('local_retry'))
    } catch (error) {
      return failed(db, message, digest, error)
    }
  }
}
