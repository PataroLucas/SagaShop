import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { routes } from '../../packages/contracts/dist/index.js'

const [, , queueFile, bindingFile] = process.argv
const read = path => JSON.parse(readFileSync(path))
const queues = read(queueFile)
assert.deepEqual(queues.map(q => q.name).sort(), ['inventory.in', 'ordering.in', 'payment.in'])
for (const q of queues) {
  if (q.messages_ready !== 0 || q.messages_unacknowledged !== 0) process.exit(1)
}
if (bindingFile) {
  // Ignore RabbitMQ's implicit bindings from the unnamed default exchange.
  const bindings = read(bindingFile).filter(row => row.source_name !== '')
  const actual = bindings.map(row => [row.source_name, row.routing_key, row.destination_name])
  const expected = Object.entries(routes).map(([type, [producer, consumer]]) => [producer + '.out', type + '.v1', consumer])
  assert.deepEqual(actual.sort(), expected.sort())
}
