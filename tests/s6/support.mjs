import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { call, observer, staff } from '../s3/support.mjs'

export const ordering = observer('ordering')
export const inventory = observer('inventory')
export const payment = observer('payment')
export const stores = { ordering, inventory, payment }

export async function until(label, condition, timeout = 20000) {
  const limit = performance.now() + timeout
  while (performance.now() < limit) {
    const value = await condition()
    if (value) return value
    await delay(100)
  }
  assert.fail('Timed out waiting for ' + label)
}

export function signal(name) {
  writeFileSync('/events/' + name, '', { flag: 'wx' })
}
export const barrier = (name, timeout) => until(name, () => existsSync('/events/' + name), timeout)

export async function ready() {
  for (const service of Object.keys(stores)) {
    await until(service + ' workers', async () => (await call(service, '/workers/ready')).status === 200, 45000)
  }
}

export async function stock(sku, delta) {
  const result = await call('inventory', '/v1/admin/stock/' + sku + '/adjustments',
    { token: staff, key: randomUUID(), body: { delta, reason: 'RECEIPT' } })
  assert.equal(result.status, 201)
}

export async function drained() {
  for (const [name, pool] of Object.entries(stores)) {
    if ((await pool.query(`SELECT 1 FROM ${name}.outbox WHERE sent_at IS NULL AND retired_at IS NULL LIMIT 1`)).rowCount) return false
  }
  return true
}
