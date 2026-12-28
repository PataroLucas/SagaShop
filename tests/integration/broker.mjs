import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import amqp from 'amqplib'

const actors = ['ordering', 'inventory', 'payment']

function login(username, vhost, tls) {
  const password = readFileSync('/run/shop/' + username + '.amqp', 'utf8')
  return amqp.connect({ protocol: 'amqps', hostname: 'broker', username, password, vhost, heartbeat: 5 },
    { ...tls, timeout: 4000 })
}

// Only a server-side ACCESS_REFUSED counts. A transport failure must fail the test.
async function denied(connection, attempt) {
  const channel = await connection.createConfirmChannel()
  let failure
  channel.once('error', error => { failure = error })
  await assert.rejects(attempt(channel))
  assert.equal(failure?.code, 403)
}

async function access(connection, actor) {
  const channel = await connection.createConfirmChannel()
  const key = 'unbound.' + randomUUID()
  const queue = actor + '.in'
  const exchange = actor + '.out'
  const info = await channel.checkQueue(queue)
  assert.equal(info.consumerCount, 0, 'Use an idle F2 lab')
  assert.equal(info.messageCount, 0, 'Use an empty F2 lab')
  assert.ok(!await channel.get(queue, { noAck: false }), 'Use an empty F2 lab')
  // A random, unroutable key checks write access without sending work to application queues.
  assert.equal(await publish(channel, exchange, key), 'returned')
  await denied(connection, ch => ch.assertExchange(exchange, 'direct'))
  for (const other of actors) {
    if (other !== actor) await denied(connection, ch => ch.get(other + '.in', { noAck: false }))
  }
  for (const target of ['', ...actors.filter(name => name !== actor).map(name => name + '.out')]) {
    await denied(connection, ch => publish(ch, target, key))
  }
}

async function publish(channel, exchange, key, text = key) {
  const returned = []
  const onReturn = message => returned.push([message.fields.replyCode, message.fields.routingKey])
  channel.on('return', onReturn)
  try {
    channel.publish(exchange, key, Buffer.from(text), { mandatory: true, persistent: true })
    try {
      await channel.waitForConfirms()
    } catch (error) {
      if (error.message !== 'message nacked') throw error
      assert.deepEqual(returned, [])
      return 'nacked'
    }
    if (!returned.length) return 'confirmed'
    assert.deepEqual(returned, [[312, key]])
    return 'returned'
  } finally {
    channel.off('return', onReturn)
  }
}

export async function checkBroker(tls) {
  await assert.rejects(login('fixture', 'checks', { ...tls, ca: [] }),
    { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })
  await assert.rejects(login('fixture', 'checks', { ...tls, servername: 'db' }),
    { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  const connections = new Map()
  try {
    await assert.rejects(login('fixture', 'shop', tls), /Expected ConnectionOpenOk; got <ConnectionClose/)
    for (const actor of actors) {
      await assert.rejects(login(actor, 'checks', tls), /Expected ConnectionOpenOk; got <ConnectionClose/)
      const connection = await login(actor, 'shop', tls)
      connections.set(actor, connection)
      await access(connection, actor)
    }
    if (process.env.F2_DELIVERIES === '1') await deliveries(connections)
  } finally {
    await Promise.all([...connections.values()].map(connection => connection.close()))
  }
  console.log('PASS AMQPS trust and hostname, vhost isolation, publisher, reader and configure permissions')
}

// Only the dedicated validation broker receives synthetic traffic on its service routes.
async function deliveries(connections) {
  const { routes } = await import('/work/packages/contracts/dist/messages.js')
  const channels = new Map()
  for (const [actor, connection] of connections) channels.set(actor, await connection.createConfirmChannel())
  for (const [type, [producer, queue]] of Object.entries(routes)) {
    const id = randomUUID()
    const key = type + '.v1'
    const exchange = producer + '.out'
    assert.equal(await publish(channels.get(producer), exchange, key, id), 'confirmed')
    const receiver = channels.get(queue.split('.')[0])
    const delivery = await receive(receiver, queue, id)
    assert.equal(delivery.fields.exchange, exchange)
    assert.equal(delivery.fields.routingKey, key)
    receiver.ack(delivery)
  }
  for (const [actor, channel] of channels) assert.ok(!await channel.get(actor + '.in'))
  console.log('PASS all 14 synthetic deliveries reached their intended queues on the isolated broker')
}

async function receive(channel, queue, text) {
  const deadline = performance.now() + 4000
  do {
    const message = await channel.get(queue, { noAck: false })
    if (message) {
      assert.equal(message.content.toString(), text)
      assert.equal(message.properties.deliveryMode, 2)
      return message
    }
    await delay(20)
  } while (performance.now() < deadline)
  assert.fail('Delivery timeout')
}

async function redelivery(tls, channel, queue) {
  // Leave each delivery unacknowledged on a different connection, then explicitly requeue.
  for (let i = 0; i < 25; i++) {
    const reader = await login('fixture', 'checks', tls)
    try {
      const message = await receive(await reader.createChannel(), queue, 'retry')
      assert.equal(message.fields.redelivered, i > 0)
    } finally {
      await reader.close()
    }
  }
  for (let i = 0; i < 25; i++) {
    const message = await receive(channel, queue, 'retry')
    assert.equal(message.fields.redelivered, true)
    channel.reject(message, true)
  }
  const last = await receive(channel, queue, 'retry')
  assert.ok(last.properties.headers['x-delivery-count'] >= 25)
  channel.ack(last)
  console.log('PASS one persistent delivery survived 25 disconnects and 25 requeues')
}

async function pressure(channel, exchange) {
  const queue = exchange + '.bounded'
  await channel.assertQueue(queue, quorum(1))
  try {
    await channel.bindQueue(queue, exchange, 'pressure')
    // Quorum publishers can receive a few positive confirms before the limit propagates.
    const accepted = []
    let nacks = 0
    for (let attempt = 0; attempt < 50 && nacks < 11; attempt++) {
      const text = 'item-' + accepted.length
      const result = await publish(channel, exchange, 'pressure', text)
      if (result === 'nacked') nacks++
      else {
        assert.equal(result, 'confirmed')
        assert.equal(nacks, 0)
        accepted.push(text)
      }
    }
    assert.ok(accepted.length > 0)
    assert.equal(nacks, 11)
    for (const text of accepted) channel.ack(await receive(channel, queue, text))
    const deadline = performance.now() + 4000
    while (await publish(channel, exchange, 'pressure', 'recovered') === 'nacked') {
      assert.ok(performance.now() < deadline, 'Queue did not recover')
      await delay(20)
    }
    channel.ack(await receive(channel, queue, 'recovered'))
    console.log('PASS 11 negative confirms without returns, retained accepted deliveries, recovered after drain')
  } finally {
    await channel.deleteQueue(queue)
  }
}

function quorum(maxLength) {
  return { durable: true, maxLength, overflow: 'reject-publish',
    arguments: { 'x-queue-type': 'quorum', 'x-delivery-limit': -1 } }
}

export async function fixtures(tls, stamps, mode = 'check', id = randomUUID()) {
  assert.ok(['check', 'seed', 'resume'].includes(mode))
  assert.match(id, /^[a-f0-9-]{36}$/)
  const exchange = 'fixture.' + id
  const queue = exchange + '.in'
  const connection = await login('fixture', 'checks', tls)
  try {
    const channel = await connection.createConfirmChannel()
    let keep = false
    try {
      if (mode !== 'resume') {
        await channel.assertExchange(exchange, 'direct', { durable: true })
        await channel.assertQueue(queue, quorum(5000))
        for (let i = 0; i < 10; i++) {
          assert.equal(await publish(channel, exchange, 'missing'), 'returned')
        }
        console.log('PASS 10 mandatory returns despite positive confirms')
        await channel.bindQueue(queue, exchange, 'retry')
        assert.equal(await publish(channel, exchange, 'retry'), 'confirmed')
        await redelivery(tls, channel, queue)
        await pressure(channel, exchange)
      }
      if (mode === 'seed') {
        assert.equal(await publish(channel, exchange, 'retry', JSON.stringify(stamps)), 'confirmed')
        keep = true
      } else if (mode === 'resume') {
        const message = await receive(channel, queue, JSON.stringify(stamps))
        channel.ack(message)
        console.log('PASS durable AMQP delivery and all 5 PostgreSQL migration timestamps survived restart')
      }
    } finally {
      if (!keep) {
        await channel.deleteQueue(queue)
        await channel.deleteExchange(exchange)
      }
    }
  } finally {
    await connection.close()
  }
}
