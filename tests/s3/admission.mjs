import assert from 'node:assert/strict'
import { request } from 'node:https'
import { test } from 'node:test'
import { buyer, call, tls } from './support.mjs'

// No payload is sent. A handler that waits for body parsing cannot pass.
function withheld(caller, path, headers = {}, signal = AbortSignal.timeout(1200)) {
  return new Promise((resolve, reject) => {
    const req = request({ ...tls(caller), host: 'ordering', port: 8443, path, method: 'POST', agent: false,
      signal, headers: { 'content-type': 'application/json', 'content-length': '2', ...headers },
    }, res => {
      res.resume()
      resolve(res.statusCode)
      req.destroy()
    })
    req.on('error', reject)
    req.flushHeaders()
  })
}

test('rejects unauthorized peers, unmatched routes and missing credentials before reading JSON', async () => {
  assert.equal(await withheld('identity', '/v1/quotes'), 403)
  assert.equal(await withheld('identity', '/v1/missing'), 403)
  assert.equal(await withheld('proxy', '/v1/missing'), 404)
  assert.equal(await withheld('proxy', '/v1/quotes'), 401)
  assert.equal(await withheld('proxy', '/v1/quotes', { authorization: buyer, 'content-type': 'text/plain' }), 415)
})

test('body admission is bounded, reserves probes and releases disconnected clients', async () => {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(1500)])
  const pending = Array.from({ length: 33 }, () => withheld('proxy', '/v1/quotes', { authorization: buyer }, signal))
  try {
    assert.equal(await Promise.race(pending), 503)
    assert.equal((await call('ordering', '/ready')).status, 200)
  } finally {
    controller.abort()
    await Promise.allSettled(pending)
  }
  assert.equal((await call('ordering', '/v1/cart', { token: buyer })).status, 200)
})

test('only the proxy can call probes over mTLS, including on multi-caller Inventory', async () => {
  for (const path of ['/live', '/ready', '/workers/ready']) {
    assert.equal((await call('ordering', path, { caller: 'identity' })).status, 403)
    assert.equal((await call('inventory', path, { caller: 'ordering' })).status, 403)
  }
  assert.equal((await call('ordering', '/live')).status, 200)
  assert.equal((await call('inventory', '/missing', { caller: 'ordering' })).status, 404)
})

test('rejects cookies, duplicate headers, content coding, invalid targets and bodies on GET', async () => {
  const cart = headers => call('ordering', '/v1/cart', { token: buyer, headers })
  for (const headers of [{ cookie: 'session=unused' }, { 'idempotency-key': ['a', 'b'] },
    { authorization: [buyer, buyer] }, { 'content-type': ['application/json', 'application/json'] }]) {
    assert.equal((await cart(headers)).body.code, 'invalid_request')
  }
  assert.equal((await cart({ 'content-encoding': 'gzip' })).body.code, 'unsupported_media')
  assert.equal((await call('ordering', '/v1/cart', { method: 'GET', body: {}, token: buyer, headers: { 'content-length': '2' } })).status, 400)
  for (const path of ['/v1/cart#fragment', '/v1/cart?' + 'a'.repeat(4096)]) {
    assert.equal((await call('ordering', path, { token: buyer })).status, 400)
  }
})

test('malformed routes enforce service identity and return only safe problems', async () => {
  for (const path of ['/v1/cart/items/%ZZ', '/v1/orders/%ZZ']) {
    for (const [caller, status] of [['proxy', 400], ['identity', 403]]) {
      const result = await call('ordering', path, { caller, method: 'PUT' })
      assert.equal(result.status, status)
      assert.equal(result.body.code, status === 400 ? 'invalid_request' : 'forbidden')
      assert.ok(!JSON.stringify(result.body).includes('%ZZ'))
    }
  }
})
