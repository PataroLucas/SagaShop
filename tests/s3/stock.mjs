import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buyer, call, observer, operator, peers, staff } from './support.mjs'

const db = observer('inventory')
const path = '/v1/admin/stock/'
function adjust(sku, delta, key, token = staff, reason = 'CORRECTION') {
  return call('inventory', path + sku + '/adjustments', { token, key, body: { delta, reason } })
}

test('two matching adjustments apply once and replay without Catalog', async () => {
  const key = randomUUID()
  const receipt = () => adjust('A', 10, key, staff, 'RECEIPT')
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let lookups = 0
  peers.lookup = async () => {
    if (++lookups === 2) entered.resolve()
    await resume.promise
  }
  const pending = Promise.all([receipt(), receipt()])
  await entered.promise
  const { rows } = await db.query(`
    SELECT 1 FROM pg_locks
    WHERE relation IN ('inventory.requests'::regclass, 'inventory.stock'::regclass)
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)
  resume.resolve()
  assert.equal(rows.length, 0)
  const [one, two] = await pending
  assert.equal(one.status, 201)
  assert.deepEqual(two, one)
  assert.deepEqual(one.body, { adjustmentId: one.body.adjustmentId, sku: 'A', onHand: 10, reserved: 0, version: 1 })
  peers.lookup = 'offline'
  assert.deepEqual(await receipt(), one)
  assert.equal((await adjust('A', 9, key)).body.code, 'key_conflict')
  assert.deepEqual((await call('inventory', path + 'A', { token: staff })).body,
    { sku: 'A', onHand: 10, reserved: 0, available: 10, version: 1 })
})

test('denies wrong principals and scopes a replay to the authenticated operator', async () => {
  const key = randomUUID()
  assert.equal((await adjust('B', 4, key)).status, 201)
  assert.equal((await adjust('B', 4, key, buyer)).status, 403)
  assert.equal((await adjust('B', 4, key, operator)).body.onHand, 8)
  assert.equal((await call('inventory', path + 'B', { token: staff, caller: 'ordering' })).status, 403)
  assert.equal((await call('inventory', path + 'B', { headers: { 'x-subject': 'admin' } })).status, 401)
  assert.equal((await adjust('B', -1, randomUUID(), staff, 'RECEIPT')).status, 400)
  peers.identity = 'offline'
  assert.equal((await adjust('B', 4, key)).status, 503)
})

test('serialized corrections preserve the held floor and audit sum, even on replay', async () => {
  await adjust('HELD', 12, randomUUID())
  await db.query("UPDATE inventory.stock SET reserved = 8 WHERE sku = 'HELD'")
  const keys = [randomUUID(), randomUUID()]
  const pair = await Promise.all(keys.map(key => adjust('HELD', -3, key)))
  assert.deepEqual(pair.map(r => r.status).sort(), [201, 409])
  const loser = pair.findIndex(r => r.status === 409)
  assert.equal(pair[loser].body.code, 'stock_conflict')
  await adjust('HELD', 5, randomUUID())
  peers.lookup = 'offline'
  assert.deepEqual(await adjust('HELD', -3, keys[loser]), pair[loser])
  const stock = await call('inventory', path + 'HELD', { token: staff })
  assert.deepEqual(stock.body, { sku: 'HELD', onHand: 14, reserved: 8, available: 6, version: 3 })
  const audit = await db.query("SELECT sum(delta)::int AS net FROM inventory.adjustments WHERE sku = 'HELD'")
  assert.equal(audit.rows[0].net, 14)
})

test('a failed Catalog read rolls back the claim, a concurrent winner survives that failure', async () => {
  const key = randomUUID()
  peers.lookup = 'missing'
  assert.equal((await adjust('NEW', 2, key)).status, 404)
  peers.lookup = 'offline'
  assert.equal((await adjust('NEW', 3, key)).body.code, 'dependency_unavailable')
  assert.equal((await call('inventory', path + 'NEW', { token: staff })).status, 404)
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  peers.lookup = async () => { entered.resolve(); await resume.promise; return 'offline' }
  const pending = adjust('NEW', 4, key)
  await entered.promise
  delete peers.lookup
  const winner = await adjust('NEW', 4, key)
  resume.resolve()
  assert.equal(winner.status, 201)
  assert.deepEqual(await pending, winner)
})

test('availability belongs to Ordering, takes whole batches and subtracts reserved units', async () => {
  await adjust('READ', 9, randomUUID())
  await db.query("UPDATE inventory.stock SET reserved = 7 WHERE sku = 'READ'")
  const request = (items, caller = 'ordering') =>
    call('inventory', '/internal/v1/availability', { body: { items }, caller })
  const line = { sku: 'READ', qty: 2 }
  assert.equal((await request([line], 'proxy')).status, 403)
  assert.equal((await request([line, line])).status, 400)
  assert.deepEqual(await request([line, { sku: 'NONE', qty: 1 }]), {
    status: 200, body: { items: [{ sku: 'READ', available: true }, { sku: 'NONE', available: false }] },
  })
  assert.equal((await request([{ ...line, qty: 3 }])).body.items[0].available, false)
})

test('a timed out stock lock leaves no claim and the same key can succeed once', async () => {
  await adjust('BUSY', 10, randomUUID())
  const key = randomUUID()
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT 1 FROM inventory.stock WHERE sku = 'BUSY' FOR UPDATE")
    const blocked = await adjust('BUSY', 1, key)
    assert.equal(blocked.status, 503)
    assert.equal(blocked.body.code, 'retry_later')
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
  const success = await adjust('BUSY', 1, key)
  assert.equal(success.body.onHand, 11)
  assert.deepEqual(await adjust('BUSY', 1, key), success)
})

test('concurrent reuse with different targets cannot mutate both SKUs', async () => {
  const key = randomUUID()
  const results = await Promise.all([adjust('LEFT', 5, key), adjust('RIGHT', 4, key)])
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409])
  assert.equal(results.find(r => r.status === 409).body.code, 'key_conflict')
  const states = await Promise.all(['LEFT', 'RIGHT'].map(sku => call('inventory', path + sku, { token: staff })))
  assert.deepEqual(states.map(r => r.status).sort(), [200, 404])
})
