// Run from the checks container on the private network.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const mode = process.argv[2]
assert.ok(['healthy', 'no-broker', 'no-db', 'locked', 'drain'].includes(mode))
const canary = 'f4-untrusted-canary'
async function probe(path) {
  const response = await fetch('http://ordering:8080' + path + '?key=' + canary, {
    headers: { authorization: 'Bearer ' + canary, 'x-request-id': canary },
    signal: AbortSignal.timeout(2300),
  })
  const text = await response.text()
  assert.ok(!text.includes(canary), 'Reflected a canary')
  if (path.endsWith('ready')) assert.equal(response.headers.get('cache-control'), 'no-store')
  return { status: response.status, body: JSON.parse(text) }
}

async function verify() {
  assert.deepEqual(await probe('/live'), { status: 200, body: { live: true } })
  const broker = mode === 'no-broker' ? 'degraded' : 'ready'
  for (const path of ['/ready', '/workers/ready']) {
    const ready = mode === 'healthy' || (path === '/ready' && mode === 'no-broker')
    assert.deepEqual(await probe(path), { status: ready ? 200 : 503, body: { ready, broker } })
  }
  assert.deepEqual(await probe('/' + canary), { status: 404, body: { error: 'not_found' } })
}

if (mode === 'drain') {
  assert.equal((await probe('/ready')).status, 503)
} else if (mode === 'locked') {
  await verify()
} else {
  const deadline = performance.now() + 25_000
  for (;;) {
    try {
      await verify()
      break
    } catch (error) {
      if (performance.now() >= deadline) throw error
      await delay(200)
    }
  }
}
console.log('PASS Ordering probes', mode)
