import { checkLogs } from './s2-logs.mjs'
import { catalog } from './catalog.mjs'
import { shopping } from './shopping.mjs'
import { races } from './identity-races.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:https'
import { connect } from 'node:tls'
import { decodeRequest, readResponse, validProblem } from '../../packages/contracts/dist/index.js'

const joint = process.argv.includes('--shopping')
const LAB = (joint ? 'shop-s2-s3-test-' : 'shop-s2-test-') + randomBytes(5).toString('hex')
const env = { ...process.env, LAB }
const compose = (...args) => execFileSync('sh', ['infrastructure/compose/s2.sh', ...args],
  { env, encoding: 'utf8', timeout: 90_000 }).trim()
const sql = (statement, db = 'identity') => compose('exec', '-T', '-u', 'postgres', 'db',
  'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-d', db, '-c', statement)
const secret = () => randomBytes(24).toString('hex')
const sensitive = new Set()
function credentials() {
  const account = { email: secret() + '@example.invalid', password: secret() }
  sensitive.add(account.email)
  sensitive.add(account.password)
  return account
}
let port
const caFile = '.local/' + LAB + '/ca.crt'
function call(method, path, status, body, token, extra = {}) {
  const data = typeof body === 'object' ? JSON.stringify(body) : body
  const headers = { ...(data && { 'content-type': 'application/json' }),
    ...(token && { authorization: 'Bearer ' + token }), ...extra }
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', servername: 'localhost', ca: readFileSync(caFile), port, method, path, headers,
      signal: AbortSignal.timeout(4000) }, async res => {
      try {
        const chunks = []
        for await (const chunk of res) chunks.push(chunk)
        const raw = Buffer.concat(chunks)
        assert.ok(raw.length <= 32768)
        const response = { status: res.statusCode, headers: res.headers,
          body: raw.length ? JSON.parse(raw) : undefined }
        if (status !== null) assert.equal(response.status, status, method + ' ' + path.split('?')[0])
        assert.equal(res.headers['cache-control'], 'no-store')
        if (response.status >= 400) assert.ok(validProblem(response))
        if (response.body?.accessToken) sensitive.add(response.body.accessToken)
        resolve(response)
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.end(data)
  })
}
const signup = account => call('POST', '/v1/users', 202, account)
const login = async account => (await call('POST', '/v1/sessions', 201, account)).body.accessToken
const current = async (token, status = 200) => (await call('GET', '/v1/sessions/current', status, undefined, token)).body

async function saturation(token) {
  // Warm the TLS connections before submitting simultaneous independent logins.
  await Promise.all(Array.from({ length: 10 }, () => current(token)))
  let overloaded = false
  const results = await Promise.all(Array.from({ length: 10 }, async () => {
    const res = await call('POST', '/v1/sessions', null, credentials())
    if (res.status === 401) return res.status
    assert.equal(res.status, 503)
    assert.equal(res.body.code, 'retry_later')
    assert.equal(res.headers['retry-after'], '1')
    if (!overloaded) {
      overloaded = true
      // Probe as soon as the first refusal arrives, while admitted logins are in flight.
      assert.deepEqual((await current(token)).permissions, [])
    }
    return res.status
  }))
  assert.ok(results.includes(401), 'Expected admitted password checks')
  assert.ok(overloaded, 'Expected password backpressure')
  console.log('PASS bounded password checks, retry response and concurrent session lookup')
}

async function identity() {
  const account = credentials()
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, servername: 'wrong.invalid', ca: readFileSync(caFile) })
    socket.once('secureConnect', () => { socket.end(); resolve() })
    socket.once('error', reject)
  }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  const ports = JSON.parse(compose('config', '--format', 'json')).services
  assert.deepEqual(Object.values(ports).flatMap(s => s.ports ?? []).map(p => [p.host_ip, p.published]),
    [['127.0.0.1', env.S2_TEST_PORT || '0']])
  await call('GET', '/live', 404)
  await call('GET', '/v1/unknown', 400, undefined, undefined, { host: 'untrusted.invalid' })
  await call('DELETE', '/v1/products', 400, undefined, undefined, { cookie: 'session=unused' })
  await call('POST', '/v1/unknown', 415, {}, undefined, { 'content-encoding': 'gzip' })
  await call('POST', '/v1/unknown', 400, {}, undefined, { 'content-type': ['application/json', 'text/plain'] })
  await call('POST', '/v1/unknown', 404, 'x'.repeat(32769))
  await call('PUT', '/v1/admin/products/A', 401, 'x'.repeat(32769))
  await call('PUT', '/v1/admin/products/A', 401, 'x'.repeat(32769), undefined, { authorization: 'Basic invalid' })
  await call('GET', '/v1/sessions/%ZZ', 400)
  await call('GET', '/v1/products/' + 'A'.repeat(130), 400)
  await call('GET', '/v1/categories?limit=1&limit=2', 400)
  const injected = 'f'.repeat(32)
  sensitive.add(injected)
  const rejected = await call('GET', '/v1/sessions/current', 401, undefined, undefined, { 'x-trace-id': injected })
  assert.notEqual(rejected.body.traceId, injected)
  await call('POST', '/internal/v1/introspect', 404)
  await call('GET', '/v1/sessions/current', 401, undefined, undefined, { 'x-user': secret() })
  await call('GET', '/v1/sessions/current', 400, undefined, undefined, { host: 'untrusted.invalid' })
  await call('POST', '/v1/users', 400, { ...account, permissions: ['catalog.write'] })
  await call('POST', '/v1/users', 415, account, undefined, { 'content-type': 'text/plain' })
  await call('POST', '/v1/users', 413, 'x'.repeat(32769))
  const denied = await call('POST', '/v1/sessions', 401, account, undefined, { 'x-trace-id': injected })
  assert.deepEqual((await signup(account)).body, {})
  assert.deepEqual((await signup({ ...account, email: account.email.toUpperCase() })).body, {})
  assert.equal(sql('SELECT count(*) FROM auth.users'), '1')
  await call('POST', '/v1/sessions', 401, { ...account, password: secret() })
  const token = await login(account)
  const principal = await current(token)
  assert.deepEqual(principal.permissions, [])
  const checked = decodeRequest('GET /v1/sessions/current', { headers: { authorization: 'Bearer ' + token } })
  assert.ok(readResponse(checked, await call('GET', '/v1/sessions/current', 200, undefined, token)))
  const expected = createHash('sha256').update(token).digest('hex')
  assert.ok(sql("SELECT encode(token_digest, 'hex') FROM auth.sessions") === expected)
  await saturation(token)
  await current(token + '=', 401)
  await call('GET', '/v1/sessions/current?token=x', 400, undefined, token)
  await call('GET', '/v1/sessions/current', 400, undefined, token, { cookie: 'session=unused' })
  await call('DELETE', '/v1/sessions/current', 204, undefined, token)
  await current(token, 401)
  console.log('PASS HTTPS, host and trace checks, registration, login, current session and logout')
  return denied.body.traceId
}

console.log('Isolated lab', LAB)
execFileSync(process.execPath, ['infrastructure/compose/prepare.mjs'], { env })
// Simulate a mounted secret written by a line-oriented tool in this fresh lab.
appendFileSync('.local/' + LAB + '/catalog/cursor', '\n')
// Signals do not run JS finally blocks by default. Restrict cleanup to this
// randomly named project. Only the standalone S2 lab retains its fixtures.
let stopped = false
function stop() {
  if (stopped) return
  stopped = true
  if (joint) {
    compose('down', '--volumes')
    rmSync('.local/' + LAB, { recursive: true })
  } else compose('down')
}
process.once('SIGINT', () => { stop(); process.exit(130) })
process.once('SIGTERM', () => { stop(); process.exit(143) })
try {
  compose('up', '-d', '--wait', '--wait-timeout', '60')
  const published = compose('port', 'proxy', '8443')
  assert.match(published, /^127\.0\.0\.1:[1-9]\d{0,4}$/)
  port = Number(published.split(':')[1])
  if (Number(env.S2_TEST_PORT)) assert.equal(port, Number(env.S2_TEST_PORT))
  if (joint) await shopping({ sql, credentials, signup, login, call, current, grant, compose, sensitive })
  else await standalone()
} finally {
  stop()
}

async function standalone() {
  const deniedTrace = await identity()
  await races({ env, sql, credentials, signup, login, call, current, callers, grant })
  const staffToken = await catalog({ sql, credentials, signup, login, call, current, callers, grant, compose })
  // Earlier catalog checks already consumed part of this source's public budget.
  for (let i = 0; i < 120; i++) {
    const res = await call('GET', '/v1/products?limit=1', null)
    if (res.status === 429) break
    assert.equal(res.status, 200)
  }
  await call('GET', '/v1/products', 429)
  await current(staffToken)
  await call('GET', '/v1/admin/products/A', 200, undefined, staffToken)
  console.log('PASS public read limit with session and staff reads still admitted')
  for (let i = 0; i <= 10; i++) {
    const res = await call('POST', '/v1/users', null, {}, undefined, { 'x-forwarded-for': '192.0.2.' + i })
    if (res.status === 429) break
    assert.equal(res.status, 400)
    assert.ok(i < 10, 'Expected source IP limit')
  }
  for (let i = 0; i <= 300; i++) {
    const res = await call('POST', '/v1/unknown', null, {})
    if (res.status === 429) break
    assert.equal(res.status, 404)
    assert.ok(i < 300, 'Unknown routes must count towards the source limit')
  }
  await call('DELETE', '/v1/products', 429)
  await call('GET', '/v1/sessions/%ZZ', 429)
  await call('GET', '/v1/products', 429)
  console.log('PASS source limit despite forwarded addresses')
  checkLogs({ compose, env, deniedTrace, sensitive })
}

function callers(scenario, token) {
  const result = execFileSync('sh', ['infrastructure/compose/s2.sh', 'run', '-T', '--rm', '--no-deps', 'callers'],
    { env, encoding: 'utf8', timeout: 20_000, input: JSON.stringify({ scenario, token }) })
  console.log(result.trim())
}
function grant(id, permission, action) {
  compose('exec', '-T', '-u', 'postgres', 'db', 'sh', '/etc/shop/grant.sh', id, permission, action)
}
