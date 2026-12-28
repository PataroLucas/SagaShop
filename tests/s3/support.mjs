import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:https'
import { after, afterEach, before } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { problem } from '../../packages/contracts/dist/index.js'

const { Pool } = createRequire(new URL('../../apps/ordering/package.json', import.meta.url))('pg')
const file = name => readFileSync('/run/shop/' + name)
const ca = file('ca.crt')
const tls = name => ({ ca, cert: file(name + '.crt'), key: file(name + '.key') })
export function observer(database) {
  const pool = new Pool({
    host: 'db', ssl: { ca }, database, user: database + '_migrator',
    password: file(database).toString().trim(), connectionTimeoutMillis: 2000, statement_timeout: 3000,
  })
  after(() => pool.end())
  return pool
}

const token = () => 'Bearer ' + randomBytes(32).toString('base64url')
export const staff = token(), operator = token(), buyer = token(), other = token()
const users = new Map([staff, operator, buyer, other].map(value => [value, randomUUID()]))
export function newBuyer() { const value = token(); users.set(value, randomUUID()); return value }
export const peers = {}
afterEach(() => { for (const key of Object.keys(peers)) delete peers[key] })

const upstream = createServer({ ...tls('identity'), requestCert: true, rejectUnauthorized: true }, async (req, res) => {
  const error = code => {
    const { status, headers, body } = problem(code, '1'.repeat(32), { retryAfter: 1 })
    res.writeHead(status, headers).end(JSON.stringify(body))
  }
  const send = body => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    .end(JSON.stringify(body))
  const caller = req.socket.getPeerCertificate().subject.CN
  const bearer = req.headers.authorization
  if (req.url === '/internal/v1/introspect') {
    assert.ok(['inventory', 'ordering'].includes(caller))
    if (peers.identity === 'offline') return error('dependency_unavailable')
    if (!users.has(bearer)) return error('unauthorized')
    return send({ subject: users.get(bearer), permissions: [staff, operator].includes(bearer) ? ['inventory.write'] : [],
      absoluteExpiresAt: new Date(Date.now() + 60000).toISOString() })
  }
  assert.equal(bearer, undefined)
  if (req.url.startsWith('/internal/v1/products/')) {
    assert.equal(caller, 'inventory')
    const outcome = typeof peers.lookup === 'function' ? await peers.lookup() : peers.lookup
    if (outcome === 'missing') return error('not_found')
    if (outcome === 'offline') return error('unexpected')
    return send({ sku: req.url.split('/').at(-1), active: false })
  }
  error('not_found')
})

export function call(host, path, { token, key, body, method = body ? 'POST' : 'GET', caller = 'proxy', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host, path, port: 8443, method, ...tls(caller), signal: AbortSignal.timeout(4000),
      headers: {
        ...(token ? { authorization: token } : {}), ...(key ? { 'idempotency-key': key } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}), ...headers,
      },
    }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => {
        try {
          assert.equal(res.headers['cache-control'], 'no-store')
          if ([429, 503].includes(res.statusCode)) assert.ok(Number(res.headers['retry-after']) > 0)
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks)) })
        } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
}
before(async () => {
  await new Promise(resolve => upstream.listen(8443, '0.0.0.0', resolve))
  for (const host of ['inventory', 'ordering']) {
    for (let i = 0; ; i++) {
      try {
        if ((await call(host, '/ready')).status === 200) break
      } catch (error) { if (error.code !== 'ECONNREFUSED') throw error }
      if (i === 40) throw Error(host + ' unavailable')
      await delay(100)
    }
  }
})
after(() => upstream.close())
