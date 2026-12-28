import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { call, observer } from '../s3/support.mjs'
import { buy, get } from './buyer.mjs'

const db = observer('ordering')
test('without a broker an accepted order still reaches the deadline and queues both fences', async () => {
  assert.equal((await call('ordering', '/workers/ready')).status, 503)
  const order = await buy('OFFLINE')
  await db.query('UPDATE ordering.sagas SET deadline=clock_timestamp(), next_check_at=clock_timestamp() WHERE order_id=$1', [order.id])
  for (let i = 0; i < 40 && (await get(order)).body.status === 'RESERVING'; i++) await delay(100)
  assert.equal((await get(order)).body.reason, 'DEADLINE')
  const { rows } = await db.query('SELECT route FROM ordering.outbox WHERE attempts=0 AND sent_at IS NULL ORDER BY route')
  assert.deepEqual(rows.map(row => row.route), ['ReserveStock.v1', 'ReversePayment.v1', 'UndoStock.v1'])
})
