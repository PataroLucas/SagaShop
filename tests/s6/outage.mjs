import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { call } from '../s3/support.mjs'
import { cancel, get, place, prepare } from '../s5/buyer.mjs'
import { barrier, drained, inventory, ordering, payment, ready, signal, stock, stores, until } from './support.mjs'

const seconds = Number(process.env.OUTAGE_SECONDS)
const long = seconds === 300
const total = seconds * 5

test(`N4 recovers after ${seconds}s without RabbitMQ at five attempts per second`, async t => {
  assert.ok(long || seconds === 20)
  await ready()
  await stock('LOAD', total)
  assert.ok(await drained())
  const first = await prepare('LOAD')
  signal('ready')
  await barrier('offline', 35000)
  assert.equal((await call('ordering', '/workers/ready')).status, 503)
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const accepted = []
  let shed = 0
  let maxLag = 0
  let firstRefusal
  let oldestMs
  // Schedule by monotonic time. A slow response cannot shift the next arrival.
  const pending = []
  const failures = []
  for (let i = 0; i < total; i++) {
    const due = i * 200
    await delay(Math.max(0, due - elapsed()))
    pending.push((async () => {
      const request = i === 0 ? first : await prepare('LOAD')
      const at = elapsed()
      maxLag = Math.max(maxLag, at - due)
      const order = await place(request)
      if (!order) {
        assert.ok(long && at >= 29500, 'premature overload response')
        if (firstRefusal === undefined) {
          firstRefusal = at
          const { rows: [backlog] } = await ordering.query(`SELECT extract(epoch FROM
            (clock_timestamp()-min(created_at)))*1000 AS ms FROM ordering.outbox
            WHERE sent_at IS NULL AND retired_at IS NULL AND route='ReserveStock.v1'`)
          oldestMs = Number(backlog.ms)
          assert.ok(oldestMs >= 30000)
        }
        shed++
        return
      }
      assert.ok(!long || at < 31000, 'admission continued after backlog aged')
      accepted.push(order)
    })())
    pending[i].catch(error => { failures.push(error) })
    if (failures.length) throw failures[0]
    if (i === 0) await pending[0]
    if (i % 25 === 24) t.diagnostic(JSON.stringify({ elapsedMs: elapsed(), attempts: i + 1, shed }))
    if (long && i === 165) {
      assert.ok(shed > 0)
      assert.equal((await place(first)).id, accepted[0].id)
      assert.notEqual(accepted[0].id, accepted[1].id)
      assert.equal((await cancel(accepted[1])).status, 202)
      assert.equal((await get(accepted[0])).body.status, 'RESERVING')
    }
  }
  await Promise.all(pending)
  await delay(Math.max(0, seconds * 1000 - elapsed()))
  assert.equal(accepted.length + shed, total)
  assert.ok(maxLag < 1000, 'load driver did not sustain the schedule')
  const expected = accepted.length
  assert.equal((await ordering.query('SELECT 1 FROM ordering.orders')).rowCount, expected)
  assert.equal((await ordering.query('SELECT 1 FROM ordering.outbox WHERE attempts>0 OR parked_at IS NOT NULL OR sent_at IS NOT NULL')).rowCount, 0)
  if (long) {
    assert.equal((await ordering.query(`SELECT 1 FROM ordering.sagas WHERE escalation_at IS NOT NULL
      AND escalation_at >= compensation_started_at + interval '90 seconds'
      AND undo_reissues=0 AND reverse_reissues=0 AND next_check_at IS NOT NULL`)).rowCount, expected)
    for (const order of accepted.slice(0, 2)) assert.equal((await get(order)).body.status, 'COMPENSATING')
  }
  // Include broker startup time in the recovery budget.
  const downMs = elapsed()
  signal('restore')
  const ids = accepted.map(order => order.id)
  await until('every accepted order and pending delivery', async () => {
    const { rowCount } = await ordering.query(`SELECT 1 FROM ordering.orders WHERE id=ANY($1)
      AND state IN ('CONFIRMED','FAILED','CANCELLED')`, [ids])
    return rowCount === expected && await drained()
  }, 120000)
  const recoveredMs = elapsed() - downMs
  assert.ok(recoveredMs <= 120000)
  const { rows } = await ordering.query(`SELECT id,state,reason,stock_safe,payment_safe,review_required FROM ordering.orders
    JOIN ordering.sagas ON id=order_id WHERE id=ANY($1)`, [ids])
  assert.equal(rows.length, expected)
  for (const row of rows) {
    const control = row.id === accepted[1].id
    assert.equal(row.state, long ? control ? 'CANCELLED' : 'FAILED' : 'CONFIRMED')
    assert.equal(row.reason, long ? control ? 'BUYER_CANCELLED' : 'DEADLINE' : null)
    assert.equal(row.review_required, false)
    assert.equal(row.stock_safe && row.payment_safe, long)
  }
  const { rows: [balance] } = await inventory.query("SELECT on_hand::int, reserved::int FROM inventory.stock WHERE sku='LOAD'")
  assert.deepEqual(balance, { on_hand: long ? total : 0, reserved: 0 })
  const { rows: entries } = await payment.query('SELECT order_id, effect, amount_cents FROM payment.ledger')
  assert.equal(entries.length, long ? 0 : expected)
  if (!long) {
    assert.deepEqual(entries.map(e => e.order_id).sort(), ids.sort())
    assert.ok(entries.every(e => e.effect === 'CHARGE' && e.amount_cents === '5'))
  }
  assert.equal((await payment.query("SELECT 1 FROM payment.payments WHERE state=$1", [long ? 'REVERSED' : 'APPROVED'])).rowCount, expected)
  for (const [name, pool] of Object.entries(stores)) {
    assert.equal((await pool.query(`SELECT 1 FROM ${name}.outbox WHERE attempts>0 OR parked_at IS NOT NULL`)).rowCount, 0)
    assert.equal((await pool.query(`SELECT 1 FROM ${name}.quarantine`)).rowCount, 0)
  }
  t.diagnostic(JSON.stringify({ seconds, total, accepted: expected, shed, maxLag, firstRefusal, oldestMs, downMs, recoveredMs }))
})
