import assert from 'node:assert/strict'
import { test } from 'node:test'
import { call, peers } from '../s3/support.mjs'
import { buy, get } from '../s5/buyer.mjs'
import { barrier, drained, inventory, ordering, payment, ready, signal, stock, stores, until } from './support.mjs'

async function queued() {
  const order = await buy('RESTART')
  await until('published authorization', async () => (await get(order)).body.status === 'AUTHORIZING' && await drained())
  return order
}
async function sweepTime(order) {
  const { rows: [row] } = await inventory.query(`SELECT extract(epoch FROM (at-held_until))*1000 AS ms
    FROM inventory.reservations JOIN inventory.movements USING (order_id)
    WHERE effect='RELEASE' AND order_id=$1`, [order.id])
  return row && { ms: Number(row.ms) }
}
async function degraded() {
  for (const service of ['ordering', 'inventory']) {
    await until('owned database ready after restart', async () => {
      try {
        return (await call(service, '/ready')).status === 200
      } catch (error) {
        if (!['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) throw error
        return false
      }
    })
    await until('degraded worker readiness', async () => (await call(service, '/workers/ready')).status === 503)
  }
}

test('hold expiry and deadlines survive a broker outage and restart of both owners', async t => {
  await ready()
  await stock('RESTART', 2)
  signal('hold')
  await barrier('held')
  const first = await queued()
  const healthy = await until('live Inventory sweep', () => sweepTime(first), 66000)
  assert.ok(healthy.ms >= 0 && healthy.ms <= 5000)
  await until('only stock compensated', async () => (await ordering.query(`SELECT FROM ordering.sagas
    WHERE order_id=$1 AND stock_safe AND NOT payment_safe`, [first.id])).rowCount)
  assert.equal((await get(first)).body.status, 'COMPENSATING')
  const second = await queued()
  signal('disconnect')
  await barrier('restarted', 40000)
  await degraded()
  assert.equal((await get(second)).body.status, 'AUTHORIZING')
  peers.identity = 'offline'
  assert.equal((await get(second)).status, 503)
  delete peers.identity
  const offline = await until('expiry without RabbitMQ', () => sweepTime(second), 66000)
  await until('deadline without RabbitMQ', async () => (await get(second)).body.status === 'COMPENSATING', 40000)
  assert.equal((await ordering.query("SELECT FROM ordering.orders WHERE id=$1 AND reason='DEADLINE'", [second.id])).rowCount, 1)
  assert.equal((await ordering.query(`SELECT FROM ordering.outbox WHERE route IN ('UndoStock.v1','ReversePayment.v1')
    AND sent_at IS NULL AND envelope::jsonb->>'orderId'=$1`, [second.id])).rowCount, 2)
  assert.equal((await inventory.query(`SELECT FROM inventory.outbox WHERE route='StockExpired.v1'
    AND sent_at IS NULL AND envelope::jsonb->>'orderId'=$1`, [second.id])).rowCount, 1)
  signal('recover')
  await until('both orders fenced', async () => (await ordering.query(`SELECT FROM ordering.orders
    JOIN ordering.sagas ON order_id=id WHERE state='FAILED' AND stock_safe AND payment_safe
    AND NOT review_required`)).rowCount === 2 && await drained(), 90000)
  signal('repeat')
  await barrier('disconnected')
  await degraded()
  signal('reconnect')
  await ready()
  assert.equal((await inventory.query('SELECT FROM inventory.stock WHERE on_hand=2 AND reserved=0')).rowCount, 1)
  assert.equal((await payment.query(`SELECT FROM payment.ledger GROUP BY order_id
    HAVING sum(CASE effect WHEN 'REFUND' THEN -amount_cents ELSE amount_cents END)<>0`)).rowCount, 0)
  assert.equal((await payment.query("SELECT FROM payment.payments WHERE state='REVERSED'")).rowCount, 2)
  for (const [name, pool] of Object.entries(stores)) {
    assert.equal((await pool.query(`SELECT FROM ${name}.quarantine`)).rowCount, 0)
    assert.equal((await pool.query(`SELECT FROM ${name}.outbox WHERE parked_at IS NOT NULL`)).rowCount, 0)
  }
  t.diagnostic(JSON.stringify({ healthySweepMs: healthy.ms, disconnectedSweepMs: offline.ms }))
})
