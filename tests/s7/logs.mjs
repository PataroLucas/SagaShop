import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = name => readFileSync(process.argv[2] + '/' + name, 'utf8')
const logs = read('services.log')
for (const secret of JSON.parse(read('canaries'))) assert.ok(!logs.includes(secret), 'Sensitive value in logs')
const requests = logs.trim().split('\n').map(line => JSON.parse(line)).filter(row => row.requestId)
assert.ok(requests.some(row => row.operation === '/v1/quotes'))
for (const row of requests) {
  assert.match(row.traceId, /^[0-9a-f]{32}$/)
  assert.ok(row.durationMs >= 0 && row.level && row.service)
}
