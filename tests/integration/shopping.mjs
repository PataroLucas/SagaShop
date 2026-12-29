import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

export async function shopping({ sql, credentials, signup, login, call, current, grant, compose, sensitive }) {
  const services = JSON.parse(compose('config', '--format', 'json')).services
  assert.deepEqual(Object.keys(services).sort(), ['catalog', 'db', 'identity', 'inventory', 'ordering', 'proxy'])
  assert.deepEqual(Object.keys(services).filter(name => services[name].ports?.length), ['proxy'])
  for (const service of ['inventory', 'ordering']) {
    const source = readFileSync('apps/' + service + '/migrations/002.sql')
    const checksum = createHash('sha256').update(source).digest('hex')
    assert.equal(sql('SELECT checksum FROM foundation.migrations WHERE version = 2', service), checksum)
    assert.equal(sql("SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = current_database()", service),
      service + '_migrator')
  }
  console.log('PASS isolated shopping topology, migration checksums and schema owners')

  const staff = credentials(), buyer = credentials()
  await signup(staff)
  await signup(buyer)
  const unprivileged = await login(staff)
  const token = await login(buyer)
  const { subject } = await current(unprivileged)
  const stock = '/v1/admin/stock/BOOK'
  await call('GET', stock, 403, undefined, token)
  grant(subject, 'catalog.write', 'grant')
  grant(subject, 'inventory.write', 'grant')
  const operator = await login(staff)
  const categoryId = randomUUID()
  await call('PUT', '/v1/categories/' + categoryId, 201, { name: 'Books', slug: 'books', expectedVersion: 0 }, operator)
  const product = { categoryId, title: 'Guide', description: 'Local test', active: true,
    unitCents: 1234, currency: 'BRL', expectedVersion: 0 }
  await call('PUT', '/v1/admin/products/BOOK', 201, product, operator)

  const key = randomUUID()
  sensitive.add(key)
  const adjust = (status, delta, headers) =>
    call('POST', stock + '/adjustments', status, { delta, reason: 'RECEIPT' }, operator, headers)
  for (const invalid of [undefined, 'bad', [key, key]]) {
    const headers = invalid ? { 'idempotency-key': invalid } : {}
    assert.equal((await adjust(400, 3, headers)).body.code, 'invalid_request')
  }
  const keyed = { 'idempotency-key': key }
  const first = await adjust(201, 3, keyed)
  assert.deepEqual((await adjust(201, 3, keyed)).body, first.body)
  assert.equal((await adjust(409, 4, keyed)).body.code, 'key_conflict')
  assert.deepEqual((await call('GET', stock, 200, undefined, operator)).body,
    { sku: 'BOOK', onHand: 3, reserved: 0, available: 3, version: 1 })
  console.log('PASS real sessions, grants, offer, keyed stock replay and conflict')

  const item = '/v1/cart/items/BOOK'
  const edit = (status, qty, expectedVersion) => call('PUT', item, status, { qty, expectedVersion }, token)
  for (const qty of [0, 100]) assert.equal((await edit(422, qty, 0)).body.code, 'invalid_quantity')
  const cart = await edit(200, 2, 0)
  assert.deepEqual(cart.body, { version: 1, items: [{ sku: 'BOOK', qty: 2 }] })
  assert.deepEqual((await call('GET', '/v1/cart', 200, undefined, token)).body, cart.body)
  assert.deepEqual((await call('GET', '/v1/cart', 200, undefined, operator)).body, { version: 0, items: [] })
  const injected = 'a'.repeat(32)
  sensitive.add(injected)
  const spoofed = { traceparent: '00-' + injected + '-' + 'b'.repeat(16) + '-01', 'x-trace-id': injected }
  const quote = async cartVersion => (await call('POST', '/v1/quotes', 201, { cartVersion }, token, spoofed)).body
  const available = await quote(1)
  assert.equal(available.totalCents, 2468)
  assert.equal(available.currency, 'BRL')
  assert.deepEqual(available.lines, [{ sku: 'BOOK', title: 'Guide', qty: 2, unitCents: 1234,
    offerVersion: 1, lineCents: 2468, advisory: 'AVAILABLE' }])
  await edit(200, 4, 1)
  const short = await quote(2)
  assert.equal(short.totalCents, 4936)
  assert.equal(short.lines[0].advisory, 'INSUFFICIENT')
  assert.deepEqual((await call('DELETE', item + '?expectedVersion=2', 200, undefined, token)).body,
    { version: 3, items: [] })
  console.log('PASS cart isolation, quantity errors, exact pricing, stock advisories and deletion')

  const orders = '/v1/orders'
  const order = orders + '/' + randomUUID()
  await call('POST', orders, 404, { quoteId: available.quoteId }, token, keyed)
  await call('POST', order + '/cancel', 404, {}, token, keyed)
  for (const path of [orders, order, '/v1/notifications']) await call('GET', path, 404, undefined, token)
  console.log('PASS all five checkout and notification operations stay closed')

  const logs = compose('logs', '--no-color', '--no-log-prefix', 'proxy', 'identity', 'catalog', 'ordering', 'inventory')
  for (const secret of sensitive) assert.ok(!logs.includes(secret), 'Sensitive data or public trace reached logs')
  const events = logs.split('\n').map(line => JSON.parse(line))
  const quotes = events.filter(e => e.service === 'proxy' && e.operation === 'POST /v1/quotes' && e.outcome === 201)
  assert.equal(quotes.length, 2)
  assert.notEqual(quotes[0].traceId, quotes[1].traceId)
  for (const { traceId } of quotes) {
    assert.match(traceId, /^[0-9a-f]{32}$/)
    const hops = events.filter(e => e.traceId === traceId)
    assert.deepEqual(hops.map(e => e.service).sort(), ['catalog', 'identity', 'inventory', 'ordering', 'proxy'])
    assert.equal(new Set(hops.map(e => e.requestId)).size, 5)
  }
  console.log('PASS end-to-end W3C correlation, independent request IDs, edge trace reset and log redaction')
}
