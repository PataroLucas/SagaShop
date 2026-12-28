import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buy, cancel, get } from '../s5/buyer.mjs'
import { barrier, drained, inventory, ordering, payment, ready, signal, stock, until } from './support.mjs'
import { publisher, events, receipt } from './probe.mjs'

// The quorum queue can briefly exceed its nominal limit. Fill it only with
// copies of a command whose inbox entry is already durable.
async function saturate(command) {
  const model = await publisher()
  try {
    const channel = await model.createConfirmChannel()
    channel.on('return', () => assert.fail('Unexpected return'))
    for (let n = 0; n < 10; n++) {
      channel.publish('ordering.out', 'AuthorizePayment.v1', Buffer.from(command.envelope),
        { messageId: command.message_id, persistent: true, mandatory: true })
      try {
        await channel.waitForConfirms()
      } catch (error) {
        assert.equal(error.message, 'message nacked')
        return
      }
      await delay(100)
    }
    assert.fail('Receiver queue did not reject overflow')
  } finally {
    await model.close()
  }
}

test('eleven real nacks on one reversal leave it eligible for automatic recovery', async t => {
  await ready()
  await stock('PRESSURE', 1)
  const order = await buy('PRESSURE')
  await until('paid order', async () => (await get(order)).body.status === 'CONFIRMED' && await drained())
  signal('block')
  await barrier('blocked')
  await saturate(await receipt(order))
  assert.equal((await cancel(order)).status, 202)
  const reversal = async () => (await ordering.query(`SELECT b.message_id, b.attempts, b.parked_at, b.sent_at,
      s.stock_safe, s.payment_safe, s.reverse_reissues FROM ordering.sagas s
      JOIN ordering.outbox b ON b.op_id=s.reverse_op WHERE s.order_id=$1`, [order.id])).rows
  const [row] = await reversal()
  const rejects = () => events().filter(e => e.id === row.message_id && e.kind === 'nack').length
  await until('eleven publisher nacks', () => rejects() >= 11, 310000)
  assert.deepEqual(await reversal(), [{ message_id: row.message_id, attempts: 0, parked_at: null,
    sent_at: null, stock_safe: true, payment_safe: false, reverse_reissues: 0 }])
  assert.equal((await get(order)).body.status, 'COMPENSATING')
  t.diagnostic(JSON.stringify({ nacks: rejects() }))
  signal('reopen')
  await until('drain after restoring Payment', async () => (await get(order)).body.status === 'CANCELLED' && await drained(), 65000)
  const [final] = await reversal()
  assert.ok(final.sent_at && final.payment_safe && !final.parked_at)
  assert.equal(final.attempts, 0)
  assert.deepEqual((await payment.query('SELECT effect FROM payment.ledger ORDER BY effect')).rows, [{ effect: 'CHARGE' }, { effect: 'REFUND' }])
  assert.equal((await inventory.query("SELECT FROM inventory.movements WHERE effect='RESTOCK'")).rowCount, 1)
  assert.equal((await ordering.query("SELECT FROM ordering.notices WHERE kind='REFUNDED'")).rowCount, 1)
})
