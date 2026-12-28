import { Pool, type PoolClient } from 'pg'
import { Admission, type Group } from './admission.js'

// The gate and the pool share a single acquisition budget. A late connection
// still belongs to the pool and must never be handed to an expired request.
function acquire(pool: Pool, remainingMs: number) {
  const deadline = performance.now() + remainingMs
  return new Promise<PoolClient>((resolve, reject) => {
    let timedOut = false
    const expired = () => { timedOut = true; reject(Error('capacity')) }
    const timer = setTimeout(expired, remainingMs)
    pool.connect((error, client) => {
      clearTimeout(timer)
      if (error || !client) return reject(error ?? Error('connection'))
      if (timedOut || performance.now() >= deadline) {
        client.release()
        return expired()
      }
      resolve(client)
    })
  })
}

export function orderingDatabase(ca: Buffer, password: string, onError: () => void) {
  const admission = new Admission()
  const pool = new Pool({
    host: 'db', port: 5432, user: 'ordering', database: 'ordering', password,
    ssl: { ca, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    application_name: 'ordering', max: 8, connectionTimeoutMillis: 200,
    lock_timeout: 500, statement_timeout: 1000, query_timeout: 1250,
  })
  pool.on('error', onError)

  function run<T>(group: Group, task: (client: Pick<PoolClient, 'query'>) => Promise<T>) {
    return admission.run(group, async remainingMs => {
      const client = await acquire(pool, remainingMs)
      let failed = true
      client.on('error', onError)
      try {
        const result = await task(client)
        failed = false
        return result
      } finally {
        client.off('error', onError)
        client.release(failed)
      }
    })
  }

  function ready() {
    return run('probe', async client => {
      const { rows } = await client.query<{ ready: boolean }>(`
        SELECT current_database() = 'ordering' AND current_user = 'ordering'
          AND count(*) = 1 AND min(version) = 1 AS ready
        FROM foundation.migrations`)
      return rows[0]?.ready === true
    })
  }

  return { run, ready, close: () => pool.end() }
}
