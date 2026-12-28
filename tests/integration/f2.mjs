// Host-side operator checks. Never mount a container engine socket in the test client.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { routes } from '../../packages/contracts/dist/messages.js'

function compose(args, capture = false) {
  return execFileSync('sh', ['infrastructure/compose/lab.sh', ...args], {
    encoding: 'utf8', timeout: 120_000, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  })
}

function list(resource, ...fields) {
  const result = compose(['exec', '-T', 'broker', 'su-exec', 'rabbitmq', 'rabbitmqctl', '-q',
    'list_' + resource, '-p', 'shop', ...fields, '--formatter', 'json'], true)
  return JSON.parse(result)
}

function topology() {
  const actors = ['inventory', 'ordering', 'payment']
  const grants = list('permissions')
  assert.deepEqual(grants.map(g => g.user).sort(), actors)
  for (const { user, read, write, configure } of grants) {
    assert.equal(configure, '^$')
    assert.equal(read, '^' + user + '[.]in$')
    assert.equal(write, '^' + user + '[.]out$')
  }

  const exchanges = list('exchanges', 'name', 'type', 'durable', 'auto_delete', 'internal')
    .filter(x => x.name && !x.name.startsWith('amq.'))
  assert.deepEqual(exchanges.map(x => x.name).sort(), actors.map(a => a + '.out'))
  for (const exchange of exchanges) {
    assert.equal(exchange.type, 'direct')
    assert.ok(exchange.durable && !exchange.auto_delete && !exchange.internal)
  }

  const queues = list('queues', 'name', 'type', 'durable', 'auto_delete', 'arguments', 'messages', 'consumers')
  assert.deepEqual(queues.map(q => q.name).sort(), actors.map(a => a + '.in'))
  for (const queue of queues) {
    assert.ok(queue.durable && !queue.auto_delete)
    assert.equal(queue.type, 'quorum')
    assert.equal(queue.messages, 0, 'Use an empty F2 lab')
    assert.equal(queue.consumers, 0, 'Use an idle F2 lab')
    assert.deepEqual(Object.fromEntries(queue.arguments.map(([key, , value]) => [key, value])), {
      'x-queue-type': 'quorum', 'x-max-length': 5000, 'x-overflow': 'reject-publish', 'x-delivery-limit': -1,
    })
  }

  const bindings = list('bindings', 'source_name', 'destination_name', 'destination_kind', 'routing_key')
    .filter(b => b.source_name !== '') // skip implicit default-exchange bindings
    .map(b => [b.source_name, b.routing_key, b.destination_kind, b.destination_name])
  const expected = Object.entries(routes).map(([type, [source, target]]) =>
    [source + '.out', type + '.v1', 'queue', target])
  assert.equal(expected.length, 14)
  assert.deepEqual(bindings.sort(), expected.sort())
  console.log('PASS live shop grants, direct exchanges, quorum limits and all 14 v1 bindings')
}

const option = process.argv[2]
assert.ok(process.argv.length <= 3 && [undefined, '--restart', '--deliveries'].includes(option))
const restart = option === '--restart'
const deliver = option === '--deliveries'
const lab = process.env.LAB ?? 'shop-s1'
assert.match(lab, /^shop-s1[a-z0-9-]*$/)
if (deliver) assert.equal(lab, 'shop-s1-validation', 'Use the dedicated validation lab')
const config = JSON.parse(compose(['config', '--format', 'json'], true))
assert.equal(config.name, lab)
for (const network of ['data', 'messaging']) assert.equal(config.networks[network].internal, true)
for (const service of ['db', 'broker']) assert.ok(!config.services[service].ports?.length)

const id = randomUUID()
function check(mode) {
  topology()
  const options = deliver ? ['-e', 'F2_DELIVERIES=1'] : []
  compose(['run', '--rm', '--no-deps', '-T', ...options, 'checks', 'node', 'checks/run.mjs', mode, id])
}

check(restart ? 'seed' : 'check')
if (restart) {
  compose(['restart', 'db', 'broker'])
  compose(['up', '-d', '--no-recreate', '--wait', '--wait-timeout', '100', 'db', 'broker'])
  check('resume')
}
