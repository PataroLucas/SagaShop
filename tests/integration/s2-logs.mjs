import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { httpContracts } from '../../packages/contracts/dist/index.js'

export function checkLogs({ compose, env, deniedTrace, sensitive }) {
  // Stop only this disposable database to exercise disconnect and startup failures.
  compose('stop', 'db')
  const startup = spawnSync('sh', ['infrastructure/compose/s2.sh', 'run', '--rm', '--no-deps', '-T', 'identity'],
    { env, encoding: 'utf8', timeout: 20_000 })
  assert.equal(startup.status, 1)
  const logs = compose('logs', '--no-color', '--no-log-prefix', 'proxy', 'identity', 'catalog')
  const all = compose('logs', '--no-color') + startup.stdout + startup.stderr
  for (const value of sensitive) assert.ok(!all.includes(value), 'Sensitive value in logs')

  const events = logs.split('\n').map(line => JSON.parse(line))
  const failure = JSON.parse(startup.stdout)
  const ids = new Set()
  for (const event of [...events, failure]) {
    assert.ok(Number.isFinite(Date.parse(event.time)))
    assert.ok(['proxy', 'identity', 'catalog'].includes(event.service))
    if (typeof event.outcome !== 'number') {
      assert.deepEqual(Object.keys(event).sort(), ['level', 'operation', 'outcome', 'service', 'time'])
      continue
    }
    assert.deepEqual(Object.keys(event).sort(),
      ['durationMs', 'level', 'operation', 'outcome', 'requestId', 'service', 'time', 'traceId'])
    assert.equal(event.level, event.outcome >= 500 ? 'warn' : 'info')
    assert.ok(event.operation === 'unknown' || Object.hasOwn(httpContracts, event.operation))
    assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0)
    assert.match(event.traceId, /^[a-f0-9]{32}$/)
    assert.match(event.requestId, /^[a-f0-9]{32}$/)
    assert.notEqual(event.requestId, event.traceId)
    assert.ok(!ids.has(event.requestId))
    ids.add(event.requestId)
  }
  const hops = events.filter(e => e.traceId === deniedTrace)
  assert.deepEqual(hops.map(e => e.service).sort(), ['identity', 'proxy'])
  assert.ok(hops.every(e => e.operation === 'POST /v1/sessions' && e.outcome === 401))
  assert.ok(events.some(e => e.operation === 'unknown' && e.outcome === 404))
  const read = events.find(e => e.service === 'proxy' && e.operation === 'GET /v1/admin/products/{sku}' && e.outcome === 200)
  assert.ok(read)
  const lookup = events.filter(e => e.traceId === read.traceId)
  assert.deepEqual(lookup.map(e => e.service).sort(), ['catalog', 'identity', 'proxy'])
  assert.ok(lookup.some(e => e.operation === 'POST /internal/v1/introspect' && e.outcome === 200))
  assert.ok(events.some(e => e.operation === 'shutdown' && e.outcome === 'stopped' && e.level === 'info'))
  assert.ok(events.some(e => e.operation === 'database' && e.outcome === 'disconnected' && e.level === 'warn'))
  assert.equal(failure.operation, 'startup')
  assert.equal(failure.outcome, 'failed')
  assert.equal(failure.level, 'error')
  console.log('PASS structured HTTP and lifecycle logs, per-hop IDs, trace propagation and redaction')
}
