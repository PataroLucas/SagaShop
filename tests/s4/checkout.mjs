import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { checkout } from '../../apps/ordering/dist/checkout.js'
import { minuteLimit } from '../../apps/ordering/dist/limits.js'
import { runtime } from './runtime.mjs'
import { test } from 'node:test'
import { decode } from '../../packages/contracts/dist/index.js'
import { call, newBuyer, observer } from '../s3/support.mjs'

const ordering = runtime('ordering')
const db = observer('ordering')
const quote = (token, cartVersion) => call('ordering', '/v1/quotes', { token, body: { cartVersion } })
const buy = (token, quoteId, key = randomUUID()) => call('ordering', '/v1/orders', { token, key, body: { quoteId } })
async function basket() {
  const token = newBuyer()
  for (const [sku, qty, expectedVersion] of [['Z', 3, 0], ['APRICOT', 2, 1]]) {
    const edit = await call('ordering', '/v1/cart/items/' + sku, { token, method: 'PUT', body: { qty, expectedVersion } })
    assert.equal(edit.status, 200)
  }
  const issued = await quote(token, 2)
  assert.equal(issued.status, 201)
  return { token, quoteId: issued.body.quoteId, key: randomUUID() }
}

test('one durable acceptance copies the exact snapshot and replays its Location', async () => {
  const { token, quoteId, key } = await basket()
  const accepted = await buy(token, quoteId, key)
  assert.equal(accepted.status, 202)
  const { orderId } = accepted.body
  assert.deepEqual(accepted.body, { orderId, status: 'RESERVING' })
  assert.equal(accepted.location, '/v1/orders/' + orderId)
  assert.deepEqual(await buy(token, quoteId, key), accepted)
  assert.deepEqual((await call('ordering', '/v1/cart', { token })).body, { version: 3, items: [] })
  const { rows } = await db.query(`
    SELECT o.total_cents, o.state, s.deadline = o.created_at + interval '90 seconds' AS deadline,
           t.version, b.envelope, b.route, b.sent_at
    FROM ordering.orders o JOIN ordering.sagas s ON s.order_id = o.id
    JOIN ordering.transitions t ON t.order_id = o.id JOIN ordering.outbox b ON b.op_id = s.reserve_op
    WHERE o.id = $1 AND o.quote_id = $2`, [orderId, quoteId])
  assert.equal(rows.length, 1)
  const row = rows[0]
  assert.equal(row.total_cents, '261')
  assert.equal(row.state, 'RESERVING')
  assert.equal(row.version, '1')
  assert.ok(row.deadline)
  assert.equal(row.sent_at, null)
  const command = decode({ body: Buffer.from(row.envelope), exchange: 'ordering.out',
    routingKey: row.route, queue: 'inventory.in' })
  assert.equal(command?.orderId, orderId)
  assert.deepEqual(command.payload.lines, [{ sku: 'APRICOT', qty: 2 }, { sku: 'Z', qty: 3 }])
  const lines = await db.query('SELECT sku, qty, unit_cents, offer_version, title FROM ordering.order_lines WHERE order_id = $1 ORDER BY sku', [orderId])
  assert.deepEqual(lines.rows, [
    { sku: 'APRICOT', qty: 2, unit_cents: '123', offer_version: '2', title: 'Product APRICOT' },
    { sku: 'Z', qty: 3, unit_cents: '5', offer_version: '2', title: 'Product Z' },
  ])
})

test('foreign, malformed and stale checkouts cannot create orders or consume the edited cart', async () => {
  const { token, quoteId, key } = await basket()
  assert.equal((await buy(newBuyer(), quoteId, key)).status, 404)
  assert.equal((await call('ordering', '/v1/orders', { token, body: { quoteId } })).status, 400)
  assert.equal((await call('ordering', '/v1/orders', { token, key, body: { quoteId, totalCents: 1 } })).status, 400)
  await call('ordering', '/v1/cart/items/Z', { token, method: 'PUT', body: { qty: 4, expectedVersion: 2 } })
  const stale = await buy(token, quoteId, key)
  assert.equal(stale.body.code, 'version_conflict')
  assert.deepEqual(await buy(token, quoteId, key), stale)
  assert.equal((await db.query('SELECT id FROM ordering.orders WHERE quote_id=$1', [quoteId])).rowCount, 0)
  assert.equal((await call('ordering', '/v1/cart', { token })).body.version, 3)
})

test('checkout races admit one revision, preserve winning and losing responses after expiry', async () => {
  for (const sameKey of [true, false]) {
    const { token, quoteId, key } = await basket()
    const sibling = (await quote(token, 2)).body.quoteId
    const attempts = Array.from({ length: 50 }, (_, i) => [token, sameKey || i % 2 ? quoteId : sibling,
      sameKey ? key : randomUUID()])
    const results = await Promise.all(attempts.map(args => buy(...args)))
    const accepted = results.find(r => r.status === 202)
    assert.ok(accepted)
    const winner = attempts[results.indexOf(accepted)]
    for (const result of results) {
      if (result.status === 202) assert.deepEqual(result, accepted)
      else if (result.status === 409) {
        assert.ok(!sameKey)
        assert.equal(result.body.code, 'revision_consumed')
        assert.equal(result.body.orderId, accepted.body.orderId)
      } else assert.ok([429, 503].includes(result.status))
    }
    const { rows: [summary] } = await db.query(`
      SELECT count(*) AS count, min(c.version) AS version FROM ordering.orders o
      JOIN ordering.carts c ON c.id = o.cart_id JOIN ordering.sagas s ON s.order_id = o.id
      JOIN ordering.outbox b ON b.op_id = s.reserve_op WHERE o.quote_id IN ($1, $2)`, [quoteId, sibling])
    assert.deepEqual(summary, { count: '1', version: '3' })
    await db.query(`UPDATE ordering.quotes SET issued_at = now() - interval '121 seconds',
      expires_at = now() - interval '1 second' WHERE id IN ($1,$2)`, [quoteId, sibling])
    assert.deepEqual(await buy(...winner), accepted)
    const other = winner[1] === quoteId ? sibling : quoteId
    assert.equal((await buy(token, other, winner[2])).body.code, 'key_conflict')
    if (sameKey) {
      const losingKey = randomUUID()
      const conflict = await buy(token, other, losingKey)
      assert.equal(conflict.body.code, 'revision_consumed')
      assert.equal(conflict.body.orderId, accepted.body.orderId)
      assert.deepEqual(await buy(token, other, losingKey), conflict)
      await db.query('DELETE FROM ordering.quote_lines WHERE quote_id=$1', [other])
      await db.query('DELETE FROM ordering.quotes WHERE id=$1', [other])
      assert.deepEqual(await buy(token, other, losingKey), conflict)
      assert.equal((await buy(token, other)).status, 404)
    } else {
      assert.equal(results.filter(r => r.status === 202).length, 1)
      assert.ok(results.some(r => r.status === 409))
    }
  }
})

test('fresh checkout limits cannot block replay and misses leave no abandoned key', async () => {
  const { token, quoteId, key } = await basket()
  const accepted = await buy(token, quoteId, key)
  for (let i = 1; i < 10; i++) assert.equal((await buy(token, quoteId)).status, 409)
  const denied = randomUUID()
  assert.equal((await buy(token, quoteId, denied)).status, 429)
  for (let i = 11; i < 120; i++) assert.deepEqual(await buy(token, quoteId, key), accepted)
  assert.equal((await buy(token, quoteId, key)).status, 429)
})

test('a quote expiring while the checkout waits on the cart is rejected after the lock', async () => {
  const { token, quoteId, key } = await basket()
  const lock = await db.connect()
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM ordering.carts WHERE id=(SELECT cart_id FROM ordering.quotes WHERE id=$1) FOR UPDATE', [quoteId])
    await lock.query(`WITH cutoff AS (SELECT clock_timestamp() + interval '250 milliseconds' AS at)
      UPDATE ordering.quotes SET issued_at = at - interval '120 seconds', expires_at = at FROM cutoff WHERE id=$1`, [quoteId])
    const attempt = buy(token, quoteId, key)
    const deadline = performance.now() + 400
    while (!(await lock.query(`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rowCount) {
      assert.ok(performance.now() < deadline, 'checkout did not wait on cart')
    }
    const { rows: [timing] } = await lock.query(`SELECT expires_at > clock_timestamp() AS pending,
      pg_sleep(GREATEST(0, extract(epoch FROM expires_at - clock_timestamp())) + 0.01)
      FROM ordering.quotes WHERE id = $1`, [quoteId])
    assert.ok(timing.pending)
    await lock.query('COMMIT')
    assert.equal((await attempt).body.code, 'quote_expired')
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
  assert.equal((await call('ordering', '/v1/cart', { token })).body.version, 2)
})

test('a failed outbox insert rolls back every change and permits retry with the original key', async () => {
  const { token, quoteId, key } = await basket()
  await db.query('REVOKE INSERT ON ordering.outbox FROM ordering')
  try {
    assert.equal((await buy(token, quoteId, key)).status, 500)
    assert.equal((await call('ordering', '/v1/cart', { token })).body.version, 2)
    assert.equal((await db.query('SELECT id FROM ordering.orders WHERE quote_id = $1', [quoteId])).rowCount, 0)
  } finally {
    await db.query('GRANT INSERT ON ordering.outbox TO ordering')
  }
  assert.equal((await buy(token, quoteId, key)).status, 202)
})

test('parked backlog sheds new work at 30s but leaves replays and retired rows alone', async () => {
  const { token, quoteId, key } = await basket()
  const accepted = await buy(token, quoteId, key)
  const other = await basket()
  await db.query(`UPDATE ordering.outbox SET created_at=clock_timestamp()-interval '30 seconds',
    parked_at=clock_timestamp() WHERE envelope::jsonb->>'orderId' = $1`, [accepted.body.orderId])
  assert.equal((await buy(other.token, other.quoteId, other.key)).status, 503)
  assert.deepEqual(await buy(token, quoteId, key), accepted)
  await db.query('UPDATE ordering.outbox SET retired_at=clock_timestamp() WHERE parked_at IS NOT NULL')
  assert.equal((await buy(other.token, other.quoteId, other.key)).status, 202)
})

test('50 separate claimants at an isolated high limit consume just one revision', async () => {
  const token = newBuyer()
  const created = await call('ordering', '/v1/cart/items/X', { token, method: 'PUT', body: { qty: 1, expectedVersion: 0 } })
  assert.equal(created.status, 200)
  const a = (await quote(token, 1)).body.quoteId
  const b = (await quote(token, 1)).body.quoteId
  const { rows: [owner] } = await db.query('SELECT subject FROM ordering.quotes WHERE id=$1', [a])
  const limit = minuteLimit(100)
  const results = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
    const key = randomUUID()
    for (let n = 0; ; n++) {
      try {
        return await checkout(ordering, owner.subject, key, i % 2 ? a : b, randomUUID().replaceAll('-', ''), limit)
      } catch (error) {
        if (error.code !== 'retry_later' || n >= 10) throw error
        await delay(20 + i)
      }
    }
  }))
  const winners = results.filter(r => r.status === 202)
  assert.equal(winners.length, 1)
  const losers = results.filter(r => r.body.code === 'revision_consumed')
  assert.equal(losers.length, 49)
  assert.ok(losers.every(r => r.body.orderId === winners[0].body.orderId))
})

test('disconnect before the order commits, then recover the original 202 after expiry', async () => {
  const { token, quoteId, key } = await basket()
  const lock = await db.connect()
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT id FROM ordering.carts WHERE id=(SELECT cart_id FROM ordering.quotes WHERE id=$1) FOR UPDATE', [quoteId])
    const controller = new AbortController()
    const disconnected = assert.rejects(call('ordering', '/v1/orders',
      { token, key, body: { quoteId }, signal: controller.signal }), { code: 'ABORT_ERR' })
    const deadline = performance.now() + 400
    while (!(await lock.query('SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))')).rowCount) {
      assert.ok(performance.now() < deadline, 'expected in-flight checkout')
      await delay(2)
    }
    controller.abort()
    await disconnected
    await lock.query('COMMIT')
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
  const deadline = performance.now() + 1500
  let order
  while (!order) {
    const { rows } = await db.query('SELECT id FROM ordering.orders WHERE quote_id=$1', [quoteId])
    order = rows[0]
    assert.ok(performance.now() < deadline, 'missing durable order')
    await delay(5)
  }
  await db.query(`UPDATE ordering.quotes SET issued_at=now()-interval '120 seconds', expires_at=now() WHERE id=$1`, [quoteId])
  const replay = await buy(token, quoteId, key)
  assert.equal(replay.status, 202)
  assert.equal(replay.body.orderId, order.id)
  assert.equal(replay.location, '/v1/orders/' + order.id)
})

test('a full queue including parked work rejects fresh keys without stranding the claim', async () => {
  const pending = await basket()
  const marker = randomUUID()
  await db.query(`
    WITH template AS (SELECT envelope::jsonb AS body FROM ordering.outbox LIMIT 1),
    batch AS (SELECT gen_random_uuid() AS id FROM generate_series(1, 1000))
    INSERT INTO ordering.outbox (message_id, op_id, route, envelope, parked_at)
    SELECT id, $1, 'ReserveStock.v1', (body || jsonb_build_object('messageId', id, 'opId', $1::uuid))::text,
      clock_timestamp() FROM batch, template`, [marker])
  const submit = () => buy(pending.token, pending.quoteId, pending.key)
  assert.equal((await submit()).status, 503)
  await db.query('UPDATE ordering.outbox SET retired_at=clock_timestamp() WHERE op_id=$1', [marker])
  assert.equal((await submit()).status, 202)
})

test('two carts competing for the final backlog slot cannot overshoot the limit', async () => {
  const a = await basket()
  const b = await basket()
  const marker = randomUUID()
  await db.query(`
    WITH template AS (SELECT envelope::jsonb AS body FROM ordering.outbox LIMIT 1),
    batch AS (SELECT gen_random_uuid() AS id FROM generate_series(1, 999 - (
      SELECT count(*)::integer FROM ordering.outbox WHERE sent_at IS NULL AND retired_at IS NULL)))
    INSERT INTO ordering.outbox (message_id, op_id, route, envelope)
    SELECT id, $1, 'ReserveStock.v1', (body || jsonb_build_object('messageId', id, 'opId', $1::uuid))::text
    FROM batch, template`, [marker])
  const lock = await db.connect()
  try {
    await lock.query('BEGIN')
    await lock.query(`SELECT id FROM ordering.carts WHERE id IN (
      SELECT cart_id FROM ordering.quotes WHERE id IN ($1,$2)) FOR UPDATE`, [a.quoteId, b.quoteId])
    const race = Promise.all([a, b].map(({ token, quoteId, key }) => buy(token, quoteId, key)))
    const deadline = performance.now() + 400
    while ((await lock.query('SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))')).rowCount < 2) {
      assert.ok(performance.now() < deadline, 'both requests must be waiting for their carts')
      await delay(2)
    }
    await lock.query('COMMIT')
    const replies = await race
    assert.deepEqual(replies.map(r => r.status).sort(), [202, 503])
    const retry = replies[0].status === 503 ? a : b
    await db.query('UPDATE ordering.outbox SET retired_at=clock_timestamp() WHERE op_id=$1', [marker])
    assert.equal((await buy(retry.token, retry.quoteId, retry.key)).status, 202)
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
    await db.query('UPDATE ordering.outbox SET retired_at=clock_timestamp() WHERE op_id=$1', [marker])
  }
})
