import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { decode } from '../../packages/contracts/dist/index.js'
import { call, observer, staff } from '../s3/support.mjs'

const { connect } = createRequire(new URL('../../apps/ordering/package.json', import.meta.url))('amqplib')
const orders = observer('ordering')
const stock = observer('inventory')
async function until(check, ms = 15000) {
  const end = performance.now() + ms
  while (performance.now() < end) {
    const value = await check()
    if (value) return value
    await delay(80)
  }
  assert.fail('Timed out waiting for ' + check.name)
}

test('AMQPS delivers the pending reservation, replays the outcome and expires the hold autonomously', async () => {
  const model = await connect({ protocol: 'amqps', hostname: 'broker', port: 5671, vhost: 'shop',
    username: 'ordering', password: readFileSync('/run/shop/ordering.amqp', 'utf8').trim() },
  { ca: readFileSync('/run/shop/broker-ca.crt'), timeout: 2000, rejectUnauthorized: true })
  try {
    const channel = await model.createConfirmChannel()
    const receive = () => until(async function inventoryReply() {
      const message = await channel.get('ordering.in', { noAck: false })
      if (!message) return
      const reply = decode({ exchange: message.fields.exchange, routingKey: message.fields.routingKey,
        queue: 'ordering.in', body: message.content })
      assert.ok(reply)
      assert.equal(message.properties.deliveryMode, 2)
      assert.equal(message.properties.messageId, reply.messageId)
      channel.ack(message)
      return reply
    })
    const publish = async command => {
      channel.publish('ordering.out', command.type + '.v1', Buffer.from(JSON.stringify(command)),
        { persistent: true, mandatory: true, messageId: command.messageId })
      await channel.waitForConfirms()
    }
    const { rows: [intent] } = await orders.query('SELECT envelope FROM ordering.outbox')
    const command = JSON.parse(intent.envelope)
    const first = await receive()
    assert.equal(first.type, 'StockReserved')
    for (const service of ['ordering', 'inventory']) {
      assert.equal((await call(service, '/workers/ready')).status, 200)
    }
    assert.equal(first.opId, command.opId)
    assert.equal(first.causationId, command.messageId)
    await publish(command)
    const retry = { ...command, messageId: randomUUID() }
    await publish(retry)
    const replay = await receive()
    assert.equal(replay.causationId, retry.messageId)
    assert.deepEqual(replay.payload, first.payload)
    assert.equal((await stock.query("SELECT reserved FROM inventory.stock WHERE sku='LAB'")).rows[0].reserved, '2')
    await stock.query("UPDATE inventory.reservations SET held_until=clock_timestamp() WHERE state='HELD'")
    const expiry = await receive()
    assert.equal(expiry.type, 'StockExpired')
    assert.equal(expiry.opId, first.opId)
    await publish({ ...command, messageId: randomUUID(), opId: randomUUID(), type: 'UndoStock',
      payload: { lineDigest: command.payload.lineDigest } })
    const undone = await receive()
    assert.equal(undone.type, 'StockUndone')
    assert.equal(undone.payload.priorState, 'EXPIRED')
    assert.equal(undone.payload.effect, 'NONE')
    await until(async function sentMarks() {
      return (await stock.query('SELECT 1 FROM inventory.outbox WHERE sent_at IS NOT NULL')).rowCount === 4
    })
    assert.equal((await orders.query('SELECT 1 FROM ordering.outbox WHERE sent_at IS NOT NULL AND attempts=0')).rowCount, 1)
    assert.equal((await stock.query("SELECT reserved FROM inventory.stock WHERE sku='LAB'")).rows[0].reserved, '0')
    assert.equal((await stock.query('SELECT 1 FROM inventory.movements')).rowCount, 2)

    // The synthetic broker deliberately has no StockRejected binding. Speed up the retry clock.
    const orderId = randomUUID()
    const rejected = { ...command, orderId, correlationId: orderId, messageId: randomUUID(), opId: randomUUID() }
    const correction = await call('inventory', '/v1/admin/stock/LAB/adjustments',
      { token: staff, key: randomUUID(), body: { delta: -2, reason: 'CORRECTION' } })
    assert.equal(correction.status, 201)
    await publish(rejected)
    await until(async function tenReturns() {
      const result = await stock.query(`
        UPDATE inventory.outbox SET due_at=clock_timestamp() WHERE op_id=$1 AND parked_at IS NULL`, [rejected.opId])
      if (result.rowCount) return false
      const { rows: [parked] } = await stock.query(`
        SELECT attempts, sent_at FROM inventory.outbox WHERE op_id=$1 AND parked_at IS NOT NULL`, [rejected.opId])
      if (!parked) return false
      assert.deepEqual(parked, { attempts: 10, sent_at: null })
      return true
    })
  } finally {
    await model.close()
  }
})
