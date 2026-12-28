import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { request } from 'node:https'

const file = name => readFileSync('/run/shop/' + name)
const { token, scenario } = JSON.parse(readFileSync(0, 'utf8'))
const introspect = '/internal/v1/introspect'
function call(peer, path, status, body, headersOnly = false) {
  const data = body && JSON.stringify(body)
  const options = {
    host: path === introspect || path === '/v1/users' ? 'identity' : 'catalog',
    agent: false, ca: file('ca.crt'), port: 8443, method: path.includes('/products/') ? 'GET' : 'POST', path,
    ...(peer && { key: file(peer + '.key'), cert: file(peer + '.crt') }),
    signal: AbortSignal.timeout(3000), headers: { 'x-service': 'ordering',
      ...(path === introspect && { authorization: 'Bearer ' + token }),
      ...(data && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }) },
  }
  return new Promise((resolve, reject) => {
    const req = request(options, async res => {
      try {
        const chunks = []
        for await (const chunk of res) chunks.push(chunk)
        assert.equal(res.statusCode, status)
        resolve(JSON.parse(Buffer.concat(chunks)))
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    // Withhold the entire advertised body. Admission failures must not wait for it.
    if (headersOnly) req.flushHeaders()
    else req.end(data)
  })
}

if (scenario === 'identity') {
  await assert.rejects(call(null, introspect, 200), e => /certificate required|ECONNRESET/i.test(e.message + e.code))
  await call('payment', introspect, 403)
  await call('ordering', '/v1/users', 403, {}, true)
  const samples = await Promise.all(Array.from({ length: 50 }, async () => {
    const start = performance.now()
    const session = await call('ordering', introspect, 200)
    assert.deepEqual(session.permissions, [])
    return performance.now() - start
  }))
  await call('inventory', introspect, 200)
  console.log('50 mTLS introspections, p95 including handshake', Math.round(samples.sort((a, b) => a - b)[47]), 'ms')
} else if (scenario === 'catalog') {
  const prices = '/internal/v1/prices'
  const item = '/internal/v1/products/'
  await call('payment', '/v1/unknown', 403, {}, true)
  await call('ordering', '/v1/unknown', 404, {}, true)
  await call('inventory', prices, 403, { skus: ['A'] }, true)
  await call('ordering', item + 'A', 403)
  await call('ordering', prices, 400, { skus: ['A', 'A'] })
  for (const bad of ['Z', 'ABSENT']) await call('ordering', prices, 422, { skus: ['A', bad] })
  const { offers } = await call('ordering', prices, 200, { skus: ['C', 'A'] })
  assert.deepEqual(offers.map(row => row.sku).sort(), ['A', 'C'])
  const a = offers.find(row => row.sku === 'A')
  assert.ok(a.version === 2 && [120, 130].includes(a.unitCents) && a.currency === 'BRL')
  assert.deepEqual(await call('inventory', item + 'Z', 200), { sku: 'Z', active: false })
  await call('inventory', item + 'ABSENT', 404)
  console.log('PASS exact price batches, inactive SKU and caller restrictions')
} else throw Error('Unknown scenario')
