import { Pool, type PoolClient } from 'pg'
import type { Metrics } from './metrics.js'
import { RolledBack } from './retry.js'
import { Failure } from './failure.js'

export type Connection = Pick<PoolClient, 'query'>
type Work<T> = (client: Connection) => Promise<T>
export type Slot = 'http' | 'cancel' | 'lookup' | 'probe' | 'handler' | 'relay' | 'timer' | 'monitor'

// Admission precedes pool checkout. Replays and readiness keep separate capacity.
class Slots {
  private readonly queue: { cancel: boolean, enter: () => void }[] = []
  private preferCancel = true
  constructor(private free: number) {}

  get available() { return this.free > 0 }

  async enter(slot: Slot) {
    if (this.free > 0) {
      this.free--
      return
    }
    const limit = slot === 'lookup' && !this.queue.some(waiter => waiter.cancel) ? 15 : 16
    if (this.queue.length >= limit) throw new Failure('retry_later')
    await new Promise<void>((resolve, reject) => {
      const grant = { cancel: slot === 'cancel', enter: () => { clearTimeout(timer); resolve() } }
      const timer = setTimeout(() => {
        this.queue.splice(this.queue.indexOf(grant), 1)
        reject(new Failure('retry_later'))
      }, 200)
      this.queue.push(grant)
    })
  }

  leave() {
    const first = this.queue.findIndex(waiter => waiter.cancel === this.preferCancel)
    const [next] = this.queue.splice(Math.max(0, first), 1)
    if (!next) this.free++
    else {
      this.preferCancel = !next.cancel
      next.enter()
    }
  }
}

class UnknownCommit extends Failure {
  constructor(cause: unknown) {
    super('retry_later', { cause })
  }
}

function transient(error: unknown) {
  if (!(error instanceof Error)) return false
  if ('code' in error && typeof error.code === 'string') {
    return /^(08|53|57P0)/.test(error.code) ||
      ['55P03', '57014', '40P01', '40001', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(error.code)
  }
  return error.message === 'Query read timeout' || error.message.startsWith('Connection terminated')
}

export class Database {
  private readonly pool: Pool
  private readonly onError: () => void
  private readonly slots = {
    http: new Slots(2), lookup: new Slots(1), probe: new Slots(1),
    handler: new Slots(2), relay: new Slots(1), timer: new Slots(1),
  }

  constructor(name: 'ordering' | 'inventory' | 'payment', ca: Buffer, password: string, onError: () => void,
    readonly metrics?: Metrics) {
    this.onError = onError
    this.pool = new Pool({
      host: 'db', user: name, database: name, password, application_name: name,
      ssl: { ca, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      max: 8, connectionTimeoutMillis: 200, lock_timeout: 500,
      statement_timeout: 1000, query_timeout: 1200, idle_in_transaction_session_timeout: 1500,
    })
    this.pool.on('error', onError)
  }

  async run<T>(slot: Slot, work: Work<T>) {
    const gate = this.slots[slot === 'cancel' ? 'lookup' : slot === 'monitor' ? 'timer' : slot]
    const start = performance.now()
    const deadline = start + 200
    this.metrics?.waiting(slot)
    let admitted = false
    let acquired = false
    try {
      await gate.enter(slot)
      admitted = true
      const client = await this.acquire(deadline)
      acquired = true
      this.metrics?.acquired(slot, performance.now() - start)
      let discard = false
      const lost = () => {
        discard = true
        this.onError()
      }
      client.on('error', lost)
      try {
        return await work(client)
      } catch (error) {
        if (error instanceof Failure && !(error instanceof UnknownCommit)) throw error
        discard = true
        if (transient(error)) throw new Failure('retry_later', { cause: error })
        throw error
      } finally {
        client.off('error', lost)
        client.release(discard)
      }
    } finally {
      if (acquired) this.metrics?.released(slot)
      else this.metrics?.missed(slot, performance.now() >= deadline - 1)
      if (admitted) gate.leave()
    }
  }

  private acquire(deadline: number) {
    return new Promise<PoolClient>((resolve, reject) => {
      const remaining = deadline - performance.now()
      if (remaining <= 0) return reject(new Failure('retry_later'))
      let expired = false
      const timer = setTimeout(() => {
        expired = true
        reject(new Failure('retry_later'))
      }, remaining)
      this.pool.connect((error, connection) => {
        clearTimeout(timer)
        if (expired || error || !connection || performance.now() >= deadline) {
          connection?.release()
          reject(new Failure('retry_later'))
        } else resolve(connection)
      })
    })
  }

  transaction<T>(work: Work<T>, slot: Slot = 'http') {
    return this.run(slot, async client => {
      await client.query('BEGIN')
      let result: T
      try {
        result = await work(client)
      } catch (error) {
        await client.query('ROLLBACK')
        if (slot === 'handler' && error instanceof Error && 'code' in error &&
            (error.code === '40001' || error.code === '40P01' || error.code === '55P03')) {
          throw new RolledBack(error)
        }
        throw error
      }
      // Once COMMIT is sent, a lost reply is ambiguous. Discard the connection
      // and leave reconciliation to a keyed retry or a fresh cart read.
      try {
        await client.query('COMMIT')
      } catch (cause) {
        this.onError()
        throw new UnknownCommit(cause)
      }
      return result
    })
  }

  // Never queue monitoring ahead of a waiting timer or open a connection for a scrape.
  async snapshot(owner: 'ordering' | 'inventory' | 'payment') {
    if (!this.slots.timer.available || !this.pool.idleCount) return
    return this.transaction(async client => {
      await client.query("SET LOCAL statement_timeout = '100ms'")
      const result = await client.query<Record<string, string>>(
        `SELECT * FROM ${owner}.transport_metrics CROSS JOIN ${owner}.domain_metrics`)
      return result.rows[0]
    }, 'monitor')
  }

  close() { return this.pool.end() }
}
