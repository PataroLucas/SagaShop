import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'
import { test } from 'node:test'
import { call } from '../s3/support.mjs'
import { buy, cancel, get, place } from '../s5/buyer.mjs'
import { barrier, drained, inventory, ordering, payment, ready, signal, stock, until } from '../s6/support.mjs'

const password = readFileSync('/run/shop/grafana-password', 'utf8').trim()
const authorization = 'Basic ' + Buffer.from('admin:' + password).toString('base64')
const grafana = 'https://grafana:3000/api/'
const prom = grafana + 'datasources/proxy/uid/shop-prom/api/v1/'
const jaeger = grafana + 'datasources/proxy/uid/shop-traces/api/'

async function read(base, path) {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(3000), redirect: 'error',
    headers: { authorization } })
  if (res.status === 404) return null
  assert.equal(res.status, 200, 'GET ' + base + path)
  return res.json()
}
async function query(expression) {
  const result = await read(prom, 'query?' + new URLSearchParams({ query: expression }))
  assert.equal(result.status, 'success')
  return result.data.result
}
const value = async expression => Number((await query(expression))[0]?.value[1])
const alert = async (name, service) => (await query(
  `ALERTS{alertname="${name}",service="${service}",alertstate="firing"}`)).length > 0

async function snapshot(phase) {
  const fields = {}
  for (const name of ['heap_bytes', 'loop_p99_seconds', 'trace_dropped_total', 'trace_queued',
    'outbox_pending', 'outbox_oldest_seconds', 'saga_oldest_seconds']) {
    const n = await value('shop_' + name + '{service="ordering"}')
    assert.ok(Number.isFinite(n), name)
    fields[name] = n
  }
  assert.ok(fields.trace_queued <= 512)
  console.log(JSON.stringify({ phase, ...fields }))
}

test('Grafana loads both data sources and the dashboard, and every PromQL expression executes', async () => {
  await ready()
  await until('dashboard provisioning', async () => {
    try {
      return (await read(grafana, 'health'))?.database === 'ok'
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error
      return false
    }
  }, 30000)
  const anonymous = await fetch(grafana + 'dashboards/uid/shop-checkout', { signal: AbortSignal.timeout(3000) })
  assert.equal(anonymous.status, 401)
  for (const url of ['https://prometheus:9090/api/v1/rules', 'https://jaeger:16686/api/v3/services']) {
    await assert.rejects(fetch(url, { signal: AbortSignal.timeout(3000) }), error =>
      /CERTIFICATE_REQUIRED|SOCKET|ECONNRESET/.test(error.cause?.code))
  }
  await assert.rejects(new Promise((resolve, reject) => {
    const req = request('https://collector:4318/v1/traces', {
      method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json' },
      cert: readFileSync('/run/shop/proxy.crt'), key: readFileSync('/run/shop/proxy.key'),
    }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    req.end('{}')
  }), error => /CERTIFICATE|UNKNOWN_CA|ECONNRESET/.test(error.code))
  const sources = await read(grafana, 'datasources')
  for (const [uid, type] of [['shop-prom', 'prometheus'], ['shop-traces', 'jaeger']]) {
    assert.ok(sources.some(ds => ds.uid === uid && ds.type === type))
    assert.equal((await read(grafana, 'datasources/uid/' + uid + '/health')).status, 'OK')
  }
  const result = await until('checkout dashboard', () => read(grafana, 'dashboards/uid/shop-checkout'))
  assert.equal(result.dashboard.panels.length, 21)
  for (const panel of result.dashboard.panels) {
    for (const target of panel.targets) await query(target.expr)
  }
  await until('three authenticated scrapes', async () => (await value('sum(up{job="checkout"})')) === 3 &&
    (await value('sum(shop_snapshot_up)')) === 3)
  const rules = await read(prom, 'rules')
  assert.ok(rules.data.groups[0].rules.length >= 9)
  assert.ok(rules.data.groups[0].rules.every(rule => rule.health === 'ok'))
})

async function probeCollector() {
  // A restarted Collector may still be binding its listener. Lost probes are never retried by the app.
  let next = 0
  let id
  await until('collector delivering to Jaeger', async () => {
    if (id && (await read(jaeger, 'traces/' + id))?.data?.[0]?.traceID === id) return true
    if (performance.now() >= next) {
      id = (await call('ordering', '/CANARYSECRET')).body.traceId
      next = performance.now() + 2000
    }
    return false
  }, 10000)
}

test('collector outage, broker outage, delayed checkout and recovery produce real alerts and a trace', async () => {
  await stock('CANARYSKU', 4)
  await probeCollector()
  await snapshot('healthy')
  assert.ok(await drained())
  signal('stop-collector')
  await barrier('sink-down')
  await call('ordering', '/v1/cart')
  await until('export loss alert', () => alert('TraceExportLoss', 'ordering'))
  signal('stop-broker')
  await barrier('broker-down')
  await probeCollector()
  const order = await buy('CANARYSKU')
  await until('outbox age alarm', () => alert('OutboxDelayed', 'ordering'), 45000)
  await snapshot('offline')
  assert.equal(await alert('UnroutableMessage', 'ordering'), false)
  assert.equal((await place(order)).id, order.id)
  const { rows: [saved] } = await ordering.query(
    "SELECT traceparent FROM ordering.requests WHERE body->>'orderId'=$1", [order.id])
  const id = saved.traceparent.split('-')[1]
  signal('resume')
  await barrier('broker-up', 50000)
  await ready()
  await until('confirmed after recovery', async () => (await get(order)).body.status === 'CONFIRMED' && await drained())
  const trace = await until('all six AMQP hops stored in Jaeger', async () => {
    const current = (await read(jaeger, 'traces/' + id))?.data?.[0]
    if (current?.spans.filter(s => s.operationName.startsWith('receive ')).length === 6) return current
  })
  assert.deepEqual(Object.values(trace.processes).map(p => p.serviceName).sort(), ['inventory', 'ordering', 'payment'])
  const search = new URLSearchParams({ service: 'ordering', operation: 'POST /v1/orders', limit: '10' })
  const found = await read(jaeger, 'traces?' + search)
  assert.ok(found.data.some(t => t.traceID === id))
  assert.ok(trace.spans.some(s => s.operationName === 'POST /v1/orders'))
  assert.ok(trace.spans.some(s => s.tags.some(t => t.key === 'shop.order_id' && t.value === order.id)))
  for (const secret of ['CANARYSECRET', 'CANARYSKU', order.quoteId, order.token.slice(7), order.key]) {
    assert.ok(!JSON.stringify(trace).includes(secret))
  }
  // A publication can be acknowledged before the final result is consumed.
  // Wait for a sample of the terminal saga, even if the outbox has already drained.
  await until('outbox alarm cleared and saga complete', async () => !(await alert('OutboxDelayed', 'ordering')) &&
    await value('shop_outbox_pending{service="ordering"}') === 0 &&
    await value('shop_saga_oldest_seconds{service="ordering"}') === 0 &&
    await value('sum(shop_snapshot_up)') === 3)
  await snapshot('recovered')
  console.log('Recovered trace ' + id)
})

test('a temporary stock discrepancy raises an invariant alarm that clears after restoration', async () => {
  const adjust = n => inventory.query("UPDATE inventory.stock SET on_hand=on_hand+$1 WHERE sku='CANARYSKU'", [n])
  assert.equal(await alert('InvariantMismatch', 'inventory'), false)
  assert.equal((await adjust(1)).rowCount, 1)
  try {
    await until('inventory mismatch alarm', () => alert('InvariantMismatch', 'inventory'))
  } finally {
    await adjust(-1)
  }
  await until('invariant alarm cleared', async () => !(await alert('InvariantMismatch', 'inventory')) &&
    await value('sum(shop_invariant_mismatches)') === 0)
})

test('a missing payment decision is visible even when the refunded ledger nets to zero', async () => {
  const order = await buy('CANARYSKU')
  await until('confirmed before refund', async () => (await get(order)).body.status === 'CONFIRMED')
  assert.equal((await cancel(order)).status, 202)
  await until('refund complete', async () => (await get(order)).body.status === 'CANCELLED' && await drained())
  const { rows: [saved] } = await payment.query(
    "SELECT decision_id FROM payment.payments WHERE order_id=$1 AND state='REVERSED'", [order.id])
  assert.ok(saved.decision_id)
  const setDecision = id => payment.query('UPDATE payment.payments SET decision_id=$2 WHERE order_id=$1', [order.id, id])
  assert.equal(await alert('InvariantMismatch', 'payment'), false)
  await setDecision(null)
  try {
    await until('payment mismatch alarm', () => alert('InvariantMismatch', 'payment'))
  } finally {
    await setDecision(saved.decision_id)
  }
  await until('ledger alarm cleared', async () => !(await alert('InvariantMismatch', 'payment')) &&
    await value('shop_invariant_mismatches{service="payment"}') === 0)
})
