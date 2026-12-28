import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const { Client } = createRequire(new URL('../../apps/ordering/package.json', import.meta.url))('pg')
const file = name => readFileSync('/run/shop/' + name)
const common = ['outbox', 'inbox', 'delivery_failures', 'quarantine', 'repair_audit']
const tables = {
  ordering: ['orders', 'order_lines', 'sagas', 'observations', 'transitions', 'notices'],
  inventory: ['stock', 'adjustments', 'reservations', 'reservation_lines', 'outcomes', 'movements'],
  payment: ['payments', 'ledger', 'outcomes'],
}

// Fixture-only adapter. Each connection belongs to one owner. The original
// stores are read-only and the replay path accepts only named disposable copies.
async function transaction(owner, prefix, write, work) {
  assert.ok(Object.hasOwn(tables, owner))
  assert.ok(['copy_', 'partial_', 'stale_'].includes(prefix) || (!write && prefix === ''))
  const client = new Client({
    host: 'db', ssl: { ca: file('ca.crt') }, database: prefix + owner,
    user: write ? owner : owner + '_migrator', password: file(owner + (write ? '.runtime' : '')).toString().trim(),
    connectionTimeoutMillis: 2000, statement_timeout: 3000, lock_timeout: 500,
  })
  await client.connect()
  try {
    await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } finally {
    // Closing the dedicated connection rolls back any unfinished transaction.
    await client.end()
  }
}

export function snapshot(owner, prefix) {
  return transaction(owner, prefix, false, async client => {
    const records = {}
    for (const table of [...common, ...tables[owner]]) {
      const { rows } = await client.query(`SELECT to_jsonb(t)::text AS record FROM ${owner}.${table} t ORDER BY 1`)
      records[table] = rows.map(row => JSON.parse(row.record))
    }
    records.versions = (await client.query('SELECT version, checksum FROM foundation.migrations ORDER BY version')).rows
    return records
  })
}

export async function stores(prefix) {
  const result = {}
  for (const owner of Object.keys(tables)) result[owner] = await snapshot(owner, prefix)
  return result
}

export function deliver(owner, prefix, handler, bytes) {
  const { type, producer } = JSON.parse(bytes)
  return handler({ transaction: work => transaction(owner, prefix, true, work) }, {
    queue: owner + '.in', exchange: producer + '.out', routingKey: type + '.v1', body: Buffer.from(bytes),
  })
}
