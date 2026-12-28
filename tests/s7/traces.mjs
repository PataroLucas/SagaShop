import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { after, before, test } from 'node:test'
import { call, buyer } from '../s3/support.mjs'
import { cancel, get, place, prepare } from '../s5/buyer.mjs'
import { barrier, drained, ready, signal, stock, until } from '../s6/support.mjs'

const spans = []
const file = name => readFileSync('/run/shop/' + name)
const collector = createServer({ ca: file('ca.crt'), cert: file('collector.crt'), key: file('collector.key'),
  requestCert: true, rejectUnauthorized: true }, async (req, res) => {
  assert.equal(req.url, '/v1/traces')
  assert.equal(req.headers['content-type'], 'application/json')
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const batch = JSON.parse(Buffer.concat(chunks))
  for (const group of batch.resourceSpans) {
    const service = group.resource.attributes.find(a => a.key === 'service.name').value.stringValue
    assert.equal(service, req.socket.getPeerCertificate().subject.CN)
    for (const scope of group.scopeSpans) for (const span of scope.spans) spans.push({ service, ...span })
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
})
before(() => new Promise(resolve => collector.listen(4318, '0.0.0.0', resolve)))
after(() => { collector.close(); collector.closeAllConnections() })

test('HTTP peers share a trace while public headers and customer secrets stay out of telemetry', async () => {
  await ready()
  await stock('CANARYSKU', 8)
  const injected = 'a'.repeat(32)
  const headers = { traceparent: '00-' + injected + '-' + 'b'.repeat(16) + '-01', baggage: 'email=CANARYSECRET' }
  const result = await call('ordering', '/v1/cart', { token: buyer, headers })
  assert.equal(result.status, 200)
  const bad = await call('ordering', '/CANARYSECRET?email=CANARYSECRET', { headers })
  assert.equal(bad.status, 404)
  const { key, token, quoteId } = await prepare('CANARYSKU')
  const server = await until('server span at Inventory', () => spans.find(s => s.kind === 2 &&
    s.name === 'POST /internal/v1/availability' && s.service === 'inventory'), 5000)
  await until('corresponding client span', () => spans.some(s => s.spanId === server.parentSpanId))
  const trace = spans.filter(s => s.traceId === server.traceId)
  const client = trace.find(s => s.spanId === server.parentSpanId)
  assert.equal(client?.kind, 3)
  assert.equal(client.service, 'ordering')
  assert.ok(trace.some(s => s.name === 'POST /v1/quotes' && client.parentSpanId === s.spanId))
  assert.ok(trace.some(s => s.name === 'POST /internal/v1/prices' && client.parentSpanId === s.parentSpanId))
  assert.ok(spans.some(s => s.traceId === bad.body.traceId && s.status.code === 2))
  const secrets = [injected, 'CANARYSECRET', 'CANARYSKU', buyer.slice(7), token.slice(7), key, quoteId]
  writeFileSync('/events/canaries', JSON.stringify(secrets))
  for (const secret of secrets) assert.ok(!JSON.stringify(spans).includes(secret))
})

const prop = (s, key) => s.attributes.find(a => a.key === key)?.value.stringValue
function walk(root, messages) {
  let previous = root
  for (const message of messages) {
    for (const kind of [4, 5]) {
      const next = spans.find(s => s.kind === kind && s.name === (kind === 4 ? 'send ' : 'receive ') + message &&
        s.traceId === root.traceId && s.parentSpanId === previous.spanId)
      if (!next) return false
      assert.equal(prop(next, 'shop.order_id'), prop(root, 'shop.order_id'))
      assert.ok(prop(next, 'shop.operation_id'))
      previous = next
    }
  }
  return true
}

test('a committed checkout survives an offline relay and restart with its trace and replay link', async () => {
  const checkout = await prepare('CANARYSKU')
  signal('disconnect')
  await barrier('disconnected')
  const order = await place(checkout)
  assert.ok(order)
  signal('accepted')
  await barrier('reconnected', 35000)
  await ready()
  await until('confirmed order', async () => (await get(order)).body.status === 'CONFIRMED' && await drained())
  assert.equal((await place(checkout)).id, order.id)
  const root = await until('checkout root with a safe order reference', () => spans.find(s =>
    s.name === 'POST /v1/orders' && prop(s, 'shop.order_id') === order.id && !s.links?.length), 4000)
  await until('complete AMQP chain', () => walk(root,
    ['ReserveStock', 'StockReserved', 'AuthorizePayment', 'PaymentApproved', 'CommitStock', 'StockCommitted']), 4000)
  await until('new trace linked to original checkout', () => spans.some(s => s.traceId !== root.traceId &&
    s.links?.some(link => link.traceId === root.traceId && link.spanId === root.spanId)), 4000)
  assert.equal((await cancel(order)).status, 202)
  await until('cancelled order', async () => (await get(order)).body.status === 'CANCELLED' && await drained())
  const reversal = await until('cancellation', () => spans.find(s =>
    s.name === 'POST /v1/orders/:id/cancel' && prop(s, 'shop.order_id') === order.id))
  await until('two compensation branches', () => walk(reversal, ['UndoStock', 'StockUndone']) &&
    walk(reversal, ['ReversePayment', 'PaymentReversed']))
  const all = JSON.stringify(spans)
  for (const secret of ['CANARYSKU', checkout.token.slice(7), checkout.key, checkout.quoteId]) assert.ok(!all.includes(secret))
})
