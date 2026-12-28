import { readFileSync } from 'node:fs'
import { Pool, type PoolClient, type QueryResultRow } from 'pg'
import { log } from './log.js'
import { Capacity, permits } from './permits.js'

function acquire(pool: Pool, remaining: number) {
  const deadline = performance.now() + remaining
  return new Promise<PoolClient>((resolve, reject) => {
    let expired = false
    const timer = setTimeout(() => { expired = true; reject(new Capacity()) }, remaining)
    pool.connect((error, client) => {
      clearTimeout(timer)
      if (error || !client) return reject(new Capacity())
      if (expired || performance.now() >= deadline) {
        client.release()
        return reject(new Capacity())
      }
      resolve(client)
    })
  })
}

// One autocommit statement per call. A lost reply may have committed. Never repeat it here.
export function database(service: 'identity' | 'catalog', privileges: string) {
  const run = permits(7, 64)
  const probe = permits(1, 0)
  const password = readFileSync('/run/shop/db', 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid credential')
  const pool = new Pool({
    host: 'db', user: service, database: service, password, application_name: service, max: 8,
    ssl: { ca: readFileSync('/run/shop/ca.crt'), rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeoutMillis: 200, lock_timeout: 500, statement_timeout: 1000, query_timeout: 1250,
  })
  const disconnected = () => log(service, { operation: 'database', outcome: 'disconnected' })
  pool.on('error', disconnected)

  function query<T extends QueryResultRow>(sql: string, values: unknown[], gate = run) {
    return gate(async remaining => {
      const client = await acquire(pool, remaining)
      let failed = true
      client.on('error', disconnected)
      try {
        const result = await client.query<T>(sql, values)
        failed = false
        return result.rows
      } catch (error) {
        if (error instanceof Error && 'code' in error &&
            (error.code === '55P03' || error.code === '57014')) throw new Capacity()
        throw error
      } finally {
        client.off('error', disconnected)
        client.release(failed)
      }
    }, 200)
  }
  async function ready() {
    const [row] = await query<{ ready: boolean }>(`
      SELECT current_database() = $1 AND current_user = $1 AND (${privileges})
        AND array_agg(version ORDER BY version) = ARRAY[1,2] AS ready FROM foundation.migrations`, [service], probe)
    return row?.ready === true
  }
  return { query, ready, close: () => pool.end() }
}
