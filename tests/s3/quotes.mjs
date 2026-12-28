import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { call, newBuyer, observer, peers, staff } from './support.mjs'

const db = observer('ordering')
function put(token, sku, qty, expectedVersion) {
  return call('ordering', '/v1/cart/items/' + sku, { token, method: 'PUT', body: { qty, expectedVersion } })
}
function quote(token, cartVersion, extra = {}) {
  return call('ordering', '/v1/quotes', { token, body: { cartVersion, ...extra } })
}

test('the server matches reversed prices by SKU and freezes the offer for exactly 120 seconds', async () => {
  const buyer = newBuyer()
  assert.equal((await quote(buyer, 0)).body.code, 'empty_cart')
  const stocked = await call('inventory', '/v1/admin/stock/APRICOT/adjustments', {
    token: staff, key: randomUUID(), body: { delta: 2, reason: 'RECEIPT' },
  })
  assert.equal(stocked.status, 201)
  await put(buyer, 'BERRY', 4, 0)
  await put(buyer, 'APRICOT', 2, 1)
  assert.equal((await quote(buyer, 1)).body.code, 'version_conflict')
  assert.equal((await quote(buyer, 2, { totalCents: 1 })).status, 400)
  const { status, body } = await quote(buyer, 2)
  assert.equal(status, 201)
  assert.deepEqual(body, {
    quoteId: body.quoteId, expiresAt: body.expiresAt, cartVersion: 2, currency: 'BRL', totalCents: 266,
    lines: [
      { sku: 'APRICOT', title: 'Product APRICOT', offerVersion: 2, qty: 2, unitCents: 123, lineCents: 246, advisory: 'AVAILABLE' },
      { sku: 'BERRY', title: 'Product BERRY', offerVersion: 2, qty: 4, unitCents: 5, lineCents: 20, advisory: 'INSUFFICIENT' },
    ],
  })
  peers.prices = offers => offers.map(o => ({ ...o, title: 'New', unitCents: 100, version: 3 }))
  const second = await quote(buyer, 2)
  assert.equal(second.body.totalCents, 600)
  assert.notEqual(second.body.quoteId, body.quoteId)
  peers.prices = 'inactive'
  assert.equal((await quote(buyer, 2)).body.code, 'offer_unavailable')
  const { rows: [snapshot] } = await db.query(`
    SELECT q.expires_at, q.expires_at - q.issued_at = interval '120 seconds' AS lifetime,
      q.total_cents::int, l.title, l.offer_version::int, l.unit_cents::int
    FROM ordering.quotes q JOIN ordering.quote_lines l ON q.id = l.quote_id
    WHERE q.id = $1 AND l.sku = 'APRICOT'`, [body.quoteId])
  assert.deepEqual(snapshot, {
    expires_at: new Date(body.expiresAt), lifetime: true, total_cents: 266,
    title: 'Product APRICOT', offer_version: 2, unit_cents: 123,
  })
  const available = await call('inventory', '/v1/admin/stock/APRICOT', { token: staff })
  assert.equal(available.body.available, 2)
})

async function countQuotes() {
  return (await db.query('SELECT count(*)::int AS total FROM ordering.quotes')).rows[0].total
}

test('an edit during a blocked price batch wins without waiting for the quote', async () => {
  const buyer = newBuyer()
  await put(buyer, 'PENDING', 1, 0)
  const enter = Promise.withResolvers()
  const resume = Promise.withResolvers()
  peers.prices = async offers => { enter.resolve(); await resume.promise; return offers }
  const before = await countQuotes()
  const pending = quote(buyer, 1)
  await enter.promise
  const edited = await put(buyer, 'PENDING', 2, 1)
  resume.resolve()
  assert.equal(edited.status, 200)
  assert.equal((await pending).body.code, 'version_conflict')
  assert.equal(await countQuotes(), before)
  assert.equal((await quote(buyer, 2)).body.totalCents, 10)
})

test('unavailable or invalid prices cannot issue a partial or rounded quote', async () => {
  const buyer = newBuyer()
  await put(buyer, 'G', 1, 0)
  await put(buyer, 'H', 2, 1)
  const before = await countQuotes()
  for (const bad of [
    offers => offers.slice(1),
    ([first]) => [first, first],
    offers => [...offers, { ...offers[0], sku: 'OTHER' }],
    offers => offers.map(o => ({ ...o, currency: 'USD' })),
    ...[0, 1.5, 100000001, Number.MAX_SAFE_INTEGER + 1].map(unitCents =>
      offers => offers.map(o => ({ ...o, unitCents }))),
  ]) {
    peers.prices = bad
    assert.equal((await quote(buyer, 2)).status, 502)
  }
  for (const fault of ['offline', 'reset', () => new Promise(() => {})]) {
    peers.prices = fault
    assert.equal((await quote(buyer, 2)).body.code, 'dependency_unavailable')
  }
  assert.equal(await countQuotes(), before)
})

test('the largest valid BRL cart uses exact integer arithmetic', async () => {
  const buyer = newBuyer()
  for (let i = 0; i < 20; i++) await put(buyer, 'MAX_' + i, 99, i)
  peers.prices = offers => offers.map(o => ({ ...o, unitCents: 100000000 }))
  const { status, body } = await quote(buyer, 20)
  assert.equal(status, 201)
  assert.equal(body.lines.length, 20)
  assert.equal(body.lines[0].lineCents, 9900000000)
  assert.equal(body.totalCents, 198000000000)
})

test('the quote limit is separate from edits and charged before a price lookup', async () => {
  const buyer = newBuyer()
  for (let i = 0; i < 30; i++) assert.equal((await quote(buyer, 0)).status, 422)
  assert.equal((await put(buyer, 'TEST', 1, 0)).status, 200)
  assert.equal((await quote(buyer, 1)).status, 429)
  assert.equal((await quote(newBuyer(), 0)).status, 422)
})

test('a committed price snapshot is read-only to the application role', async () => {
  const { rows: [grants] } = await db.query(`
    SELECT has_table_privilege('ordering', 'ordering.quotes', 'UPDATE,DELETE') AS quotes,
           has_table_privilege('ordering', 'ordering.quote_lines', 'UPDATE,DELETE') AS lines,
           has_database_privilege('inventory', 'ordering', 'CONNECT') AS sibling`)
  assert.deepEqual(grants, { quotes: false, lines: false, sibling: false })
})
