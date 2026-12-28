// Host operator. Only interrupt a stopped, dedicated F4 lab with its own volumes.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const lab = process.env.LAB
assert.match(lab ?? '', /^shop-s1-f4(-[a-z0-9]+)?$/, 'Set LAB to a dedicated shop-s1-f4 project')
const faults = process.argv[2] === '--faults'
assert.deepEqual(process.argv.slice(2), faults ? ['--faults'] : [])
const wrapper = 'infrastructure/compose/lab.sh'
const checks = ['run', '--rm', '--no-deps', '-T', 'checks', 'node', 'checks/ordering.mjs']
const psql = ['exec', '-T', '-u', 'postgres', 'db', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', 'ordering']
function compose(...args) {
  return execFileSync('sh', [wrapper, ...args], {
    timeout: 110_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
}
function up(...services) {
  compose('up', '-d', '--wait', '--wait-timeout', '90', ...services)
}
function probes(mode) {
  console.log(compose(...checks, mode))
}
function sql(query) {
  return compose(...psql, '-c', query)
}

const config = JSON.parse(compose('config', '--format', 'json'))
assert.equal(config.name, lab)
assert.ok(!config.services.ordering.ports?.length)
assert.equal(compose('ps', '-q'), '', 'Stop the dedicated lab before starting the test')
const secrets = ['db', 'broker'].map(file => readFileSync('.local/' + lab + '/ordering/' + file, 'utf8'))
const since = new Date().toISOString()

function verifyMissingConfig() {
  const result = spawnSync('sh', [wrapper, 'run', '--rm', '--no-deps', '-T', '-v', '/run/shop', 'ordering'],
    { encoding: 'utf8', timeout: 10_000 })
  assert.equal(result.status, 1)
  const event = JSON.parse(result.stdout)
  assert.deepEqual(Object.keys(event).sort(), ['level', 'operation', 'outcome', 'service', 'time'])
  assert.equal(event.operation, 'startup')
  assert.equal(event.outcome, 'failed')
  console.log('PASS missing configuration fails closed with a sanitized event')
}

function verifyTransport() {
  const sessions = sql(`
    SELECT bool_and(s.ssl AND a.datname = 'ordering' AND a.usename = 'ordering')
    FROM pg_stat_activity a JOIN pg_stat_ssl s USING (pid) WHERE a.application_name = 'ordering'`)
  assert.equal(sessions, 't')
  const connections = JSON.parse(compose('exec', '-T', 'broker', 'su-exec', 'rabbitmq',
    'rabbitmqctl', '-q', 'list_connections', 'user', 'ssl', 'vhost', '--formatter', 'json'))
  assert.deepEqual(connections, [{ user: 'ordering', ssl: true, vhost: 'shop' }])
  console.log('PASS Ordering uses TLS and its own PostgreSQL and RabbitMQ identities')
}

function stopOrdering() {
  const start = performance.now()
  compose('stop', 'ordering')
  const elapsed = Math.round(performance.now() - start)
  const result = JSON.parse(compose('ps', '-a', '--format', 'json', 'ordering'))
  assert.equal(result.State, 'exited')
  assert.equal(result.ExitCode, 0)
  assert.ok(elapsed < 15_000)
  console.log('PASS graceful stop in ' + elapsed + ' ms')
}

async function drainDuringProbe() {
  // Hold only a lock, with rollback on disconnect. Wait for a real blocked read
  // before sending SIGTERM so a fast, idle exit cannot satisfy the assertion.
  const lock = spawn('sh', [wrapper, ...psql], { timeout: 15_000, stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(lock, 'close')
  const lines = createInterface({ input: lock.stdout })[Symbol.asyncIterator]()
  try {
    lock.stdin.write(`BEGIN;
      SET LOCAL statement_timeout = '6s';
      SET LOCAL idle_in_transaction_session_timeout = '10s';
      LOCK TABLE foundation.migrations IN ACCESS EXCLUSIVE MODE;
      SELECT 'locked';\n`)
    assert.equal((await lines.next()).value, 'locked')
    probes('locked')
    const probe = promisify(execFile)('sh', [wrapper, ...checks, 'drain'], { timeout: 10_000 })
    lock.stdin.write(`
      DO $$ BEGIN
        WHILE NOT EXISTS (SELECT 1 FROM pg_locks
          WHERE relation = 'foundation.migrations'::regclass AND NOT granted AND mode = 'AccessShareLock')
        LOOP PERFORM pg_sleep(0.01); END LOOP;
      END $$;
      SELECT 'waiting';\n`)
    await Promise.all([probe, lines.next().then(row => {
      assert.equal(row.value, 'waiting')
      stopOrdering()
    })])
  } finally {
    lock.stdin.end('ROLLBACK;\n')
    assert.equal((await closed)[0], 0)
  }
}

function verifyLogs() {
  const text = compose('logs', '--since', since, '--no-log-prefix', '--no-color', 'ordering')
  for (const token of [...secrets, 'f4-untrusted-canary', '-----BEGIN PRIVATE KEY']) {
    assert.ok(!text.includes(token), 'Sensitive value in Ordering logs')
  }
  const events = text.split('\n').map(line => JSON.parse(line))
  assert.equal(events.filter(e => e.operation === 'startup' && e.outcome === 'listening').length, 1)
  assert.equal(events.at(-1).outcome, 'stopped')
  assert.ok(events.some(e => e.operation === 'unknown' && e.outcome === 404))
  const draining = events.findIndex(e => e.outcome === 'draining')
  assert.ok(draining > 0)
  if (faults) assert.ok(events.slice(draining).some(e => e.operation === '/ready' && e.outcome === 503))
  for (const event of events) {
    assert.equal(event.service, 'ordering')
    assert.ok(Number.isFinite(Date.parse(event.time)))
    if (typeof event.outcome === 'number') {
      assert.match(event.traceId, /^[a-f0-9]{32}$/)
      assert.equal(event.traceId, event.requestId.replaceAll('-', ''))
      assert.ok(event.durationMs >= 0)
    }
  }
  console.log('PASS one process, correlated probes, no credential or request canaries in logs')
}

try {
  const start = performance.now()
  if (faults) {
    verifyMissingConfig()
    up('db')
    console.log(compose('run', '--rm', '--no-deps', '-T', '-v',
      process.cwd() + '/apps/ordering/dist:/work/apps/ordering/dist:ro', 'checks', 'node', 'checks/admission.mjs'))
    up('ordering')
    probes('no-broker')
    up('broker')
    probes('healthy')
    for (const service of ['broker', 'db']) {
      compose('stop', service)
      probes('no-' + service)
      up(service)
      probes('healthy')
    }
  } else {
    up('db', 'broker', 'ordering')
    probes('healthy')
    const elapsed = Math.round(performance.now() - start)
    assert.ok(elapsed <= 120_000)
    console.log('PASS cached-image startup through worker readiness in ' + elapsed + ' ms')
  }
  verifyTransport()
  if (faults) await drainDuringProbe()
  else stopOrdering()
  verifyLogs()
} finally {
  compose('stop', 'ordering', 'db', 'broker')
}
