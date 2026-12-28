import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { decode } from '../../packages/contracts/dist/index.js'
import { handle, sweep } from '../../apps/inventory/dist/reservations.js'
import { call, observer, staff } from '../s3/support.mjs'
import { runtime } from './runtime.mjs'

const db = observer('inventory')
const inventory = runtime('inventory')
const adjust = (sku, delta) => call('inventory', '/v1/admin/stock/' + sku + '/adjustments',
  { token: staff, key: randomUUID(), body: { delta, reason: delta > 0 ? 'RECEIPT' : 'CORRECTION' } })
const stock = async sku => (await call('inventory', '/v1/admin/stock/' + sku, { token: staff })).body
function commands(...skus) {
  const orderId = randomUUID()
  const pairs = skus.sort().map(sku => [sku, 1])
  const lineDigest = createHash('sha256').update(JSON.stringify(pairs)).digest('hex')
  const command = (type, rest) => ({
    messageId: randomUUID(), schemaVersion: 1, type, producer: 'ordering', orderId,
    correlationId: orderId, opId: randomUUID(), causationId: randomUUID(),
    occurredAt: new Date().toISOString(), payload: { lineDigest, ...rest },
  })
  const reserve = command('ReserveStock', { lines: pairs.map(([sku, qty]) => ({ sku, qty })) })
  return { orderId, reserve, commit: command('CommitStock', { reserveOpId: reserve.opId }), undo: command('UndoStock') }
}
const fresh = message => ({ ...message, messageId: randomUUID() })
const deliver = message => handle(inventory, {
  exchange: 'ordering.out', queue: 'inventory.in', routingKey: message.type + '.v1', body: Buffer.from(JSON.stringify(message)),
})
async function replies(command) {
  const { rows } = await db.query('SELECT route, envelope FROM inventory.outbox WHERE op_id=$1 ORDER BY created_at',
    [command.opId])
  return rows.map(row => {
    const reply = decode({ body: Buffer.from(row.envelope), exchange: 'inventory.out',
      queue: 'ordering.in', routingKey: row.route })
    assert.equal(reply?.orderId, command.orderId)
    assert.equal(reply.payload.lineDigest, command.payload.lineDigest)
    return reply
  })
}

test('a multi-line hold is atomic, protects held stock and replays without extending its deadline', async () => {
  assert.equal((await adjust('AA', 2)).status, 201)
  const { reserve } = commands('BB', 'AA')
  await deliver(reserve)
  assert.equal((await replies(reserve))[0].payload.reason, 'SHORTAGE')
  assert.equal((await stock('AA')).reserved, 0)
  await adjust('BB', 1)
  await deliver(fresh(reserve))
  assert.equal((await replies(reserve))[1].payload.reason, 'SHORTAGE')
  const valid = commands('BB', 'AA')
  await deliver(valid.reserve)
  await deliver(valid.reserve)
  await deliver(fresh(valid.reserve))
  const held = await replies(valid.reserve)
  assert.equal(held.length, 2)
  assert.equal(held[0].type, 'StockReserved')
  assert.equal(Date.parse(held[0].payload.heldUntil) - Date.parse(held[0].occurredAt), 60000)
  assert.deepEqual(held[0].payload, held[1].payload)
  assert.equal((await stock('AA')).reserved, 1)
  assert.equal((await stock('BB')).reserved, 1)
  assert.equal((await adjust('BB', -1)).body.code, 'stock_conflict')
  await deliver(valid.undo)
  assert.equal((await stock('BB')).reserved, 0)
})

test('undo before reserve fences late work and remembers ABSENT', async () => {
  await adjust('EARLY', 1)
  const { reserve, undo, commit } = commands('EARLY')
  await deliver(undo)
  await deliver(reserve)
  await deliver(commit)
  await deliver(fresh(undo))
  assert.equal((await replies(reserve))[0].payload.reason, 'FENCED')
  assert.equal((await replies(commit))[0].payload.reason, 'FENCED')
  const both = await replies(undo)
  assert.equal(both.length, 2)
  for (const reply of both) assert.deepEqual(reply.payload,
    { lineDigest: undo.payload.lineDigest, effect: 'NONE', priorState: 'ABSENT' })
  assert.equal((await stock('EARLY')).version, 1)
})

test('commit and undo each move a held order once, with stable late replies', async () => {
  await adjust('COMMIT', 2)
  const { reserve, undo, commit } = commands('COMMIT')
  await deliver(reserve)
  await deliver(commit)
  assert.equal((await stock('COMMIT')).onHand, 1)
  assert.equal((await stock('COMMIT')).reserved, 0)
  await deliver(undo)
  await deliver(fresh(commit))
  await deliver(fresh(undo))
  assert.equal((await stock('COMMIT')).onHand, 2)
  assert.equal((await stock('COMMIT')).version, 4)
  for (const reply of await replies(commit)) assert.equal(reply.type, 'StockCommitted')
  for (const reply of await replies(undo)) assert.deepEqual(reply.payload,
    { lineDigest: undo.payload.lineDigest, effect: 'RESTOCKED', priorState: 'COMMITTED' })
})

test('missing commit fences a future reserve, shortage undo retains REJECTED', async () => {
  const first = commands('ABSENT')
  await deliver(first.commit)
  assert.equal((await replies(first.commit))[0].payload.reason, 'ABSENT')
  await deliver(first.reserve)
  assert.equal((await replies(first.reserve))[0].payload.reason, 'FENCED')
  const second = commands('MISSING')
  await deliver(second.reserve)
  await deliver(second.undo)
  assert.equal((await replies(second.undo))[0].payload.priorState, 'REJECTED')
})

test('wrong route, changed transport bytes, conflicting operation or digest never change stock', async () => {
  await adjust('FAULT', 1)
  const { reserve, undo, commit } = commands('FAULT')
  await deliver(reserve)
  assert.equal(await deliver({ ...reserve, causationId: randomUUID() }), 'quarantined')
  assert.equal(await deliver({ ...fresh(reserve), opId: randomUUID() }), 'quarantined')
  assert.equal(await deliver({ ...undo, payload: { lineDigest: 'f'.repeat(64) } }), 'quarantined')
  assert.equal(await deliver({ ...commit, payload: { ...commit.payload, reserveOpId: randomUUID() } }), 'quarantined')
  assert.equal(await handle(inventory, { body: Buffer.from(JSON.stringify(undo)),
    exchange: 'inventory.out', routingKey: 'UndoStock.v1', queue: 'inventory.in' }), 'quarantined')
  assert.equal((await db.query('SELECT 1 FROM inventory.quarantine')).rowCount, 5)
  assert.equal((await stock('FAULT')).reserved, 1)
  await deliver(undo)
})

test('50 distinct reservations for one unit produce one hold and 49 durable shortages', async () => {
  await adjust('LAST', 1)
  const orders = Array.from({ length: 50 }, () => commands('LAST'))
  await Promise.all(orders.map(async ({ reserve }, i) => {
    for (let n = 0; ; n++) {
      try { return await deliver(reserve) } catch (error) {
        if (error.code !== 'retry_later' || n >= 10) throw error
        await delay(20 + i)
      }
    }
  }))
  const { rows } = await db.query(`SELECT order_id, state FROM inventory.reservations
    WHERE order_id = ANY($1::uuid[])`, [orders.map(order => order.orderId)])
  assert.equal(rows.filter(row => row.state === 'REJECTED').length, 49)
  assert.equal(rows.filter(row => row.state === 'HELD').length, 1)
  assert.equal((await stock('LAST')).available, 0)
  const winner = rows.find(row => row.state === 'HELD')
  await deliver(orders.find(order => order.orderId === winner.order_id).undo)
  assert.equal((await stock('LAST')).available, 1)
})

async function blockStock(sku, run) {
  const lock = await db.connect()
  try {
    await lock.query('BEGIN')
    await lock.query('SELECT sku FROM inventory.stock WHERE sku=$1 FOR UPDATE', [sku])
    async function waiting() {
      const deadline = performance.now() + 400
      while (!(await lock.query(`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rowCount) {
        assert.ok(performance.now() < deadline, 'no waiting stock handler')
        await delay(2)
      }
    }
    await run(lock, waiting)
  } finally {
    await lock.query('ROLLBACK')
    lock.release()
  }
}

test('two undo messages contend on the same guard and retain the first HELD evidence', async () => {
  await adjust('RACE', 1)
  const { reserve, undo } = commands('RACE')
  await deliver(reserve)
  await blockStock('RACE', async (lock, waiting) => {
    const first = deliver(undo)
    await waiting()
    const second = deliver(fresh(undo))
    const deadline = performance.now() + 350
    while (!(await lock.query(`SELECT 1 FROM pg_stat_activity a JOIN pg_stat_activity b
      ON a.pid = ANY(pg_blocking_pids(b.pid)) WHERE pg_backend_pid() = ANY(pg_blocking_pids(a.pid))`)).rowCount) {
      assert.ok(performance.now() < deadline, 'second undo did not queue behind the first')
      await delay(2)
    }
    await lock.query('COMMIT')
    await Promise.all([first, second])
  })
  const both = await replies(undo)
  assert.equal(both.length, 2)
  assert.deepEqual(both[0].payload, both[1].payload)
  assert.equal(both[1].payload.priorState, 'HELD')
  assert.equal(both[1].payload.effect, 'RELEASED')
  assert.equal((await stock('RACE')).version, 3)
})

test('commit waiting past the hold cutoff releases once and emits a separate expiry fact', async () => {
  await adjust('CUTOFF', 1)
  const { reserve, commit, undo, orderId } = commands('CUTOFF')
  await deliver(reserve)
  await blockStock('CUTOFF', async (lock, waiting) => {
    await db.query(`UPDATE inventory.reservations SET held_until=clock_timestamp()+interval '220 ms' WHERE order_id=$1`, [orderId])
    const result = deliver(commit)
    await waiting()
    const { rows: [timing] } = await lock.query(`SELECT held_until > clock_timestamp() AS pending,
      pg_sleep(GREATEST(0, extract(epoch FROM held_until - clock_timestamp())) + 0.01)
      FROM inventory.reservations WHERE order_id=$1`, [orderId])
    assert.ok(timing.pending)
    assert.equal(await sweep(inventory), 0)
    await lock.query('COMMIT')
    await result
  })
  await deliver(fresh(commit))
  await deliver(undo)
  assert.equal((await replies(undo))[0].payload.priorState, 'EXPIRED')
  assert.deepEqual((await replies(reserve)).map(row => row.type), ['StockReserved', 'StockExpired'])
  assert.deepEqual((await replies(commit)).map(row => row.payload.reason), ['EXPIRED', 'EXPIRED'])
  assert.equal((await stock('CUTOFF')).version, 3)
})

test('expiry, undo and commit serialize and leave one release per reserved line', async () => {
  await adjust('DUE', 2)
  const { reserve, undo, commit, orderId } = commands('DUE')
  await deliver(reserve)
  await db.query('UPDATE inventory.reservations SET held_until=clock_timestamp() WHERE order_id=$1', [orderId])
  await Promise.all([sweep(inventory), deliver(undo), deliver(commit)])
  assert.equal((await stock('DUE')).reserved, 0)
  assert.equal((await stock('DUE')).onHand, 2)
  assert.equal((await stock('DUE')).version, 3)
  const [result] = await replies(undo)
  assert.ok(['EXPIRED', 'HELD'].includes(result.payload.priorState))
  assert.equal((await replies(commit))[0].type, 'StockCommitRejected')
  assert.equal((await replies(reserve)).length, result.payload.priorState === 'EXPIRED' ? 2 : 1)
})

test('timer expiry survives redelivery and the original reserve answer remains immutable', async () => {
  await adjust('TIMER', 2)
  const { reserve, undo, orderId } = commands('TIMER')
  await deliver(reserve)
  await db.query('UPDATE inventory.reservations SET held_until=clock_timestamp() WHERE order_id=$1', [orderId])
  assert.equal(await sweep(inventory), 1)
  assert.equal(await sweep(inventory), 0)
  await deliver(fresh(reserve))
  const facts = await replies(reserve)
  assert.deepEqual(facts.map(fact => fact.type), ['StockReserved', 'StockExpired', 'StockReserved'])
  assert.deepEqual(facts[0].payload, facts[2].payload)
  await deliver(undo)
  const [reply] = await replies(undo)
  assert.equal(reply.payload.effect, 'NONE')
  assert.equal(reply.payload.priorState, 'EXPIRED')
  assert.equal((await stock('TIMER')).available, 2)
})

test('stock lock timeout rolls back the inbox, guard and every movement before retry', async () => {
  await adjust('LOCK', 1)
  const { reserve, orderId } = commands('LOCK')
  await blockStock('LOCK', async () => {
    await assert.rejects(deliver(reserve), { code: 'retry_later' })
  })
  assert.equal((await db.query('SELECT 1 FROM inventory.reservations WHERE order_id=$1', [orderId])).rowCount, 0)
  assert.equal((await db.query('SELECT 1 FROM inventory.inbox WHERE message_id=$1', [reserve.messageId])).rowCount, 0)
  assert.equal(await deliver(reserve), 'processed')
  assert.equal((await stock('LOCK')).reserved, 1)
})

test('opposite cart order, a concurrent adjustment and one scarce line never strand a partial hold', async () => {
  await adjust('PAIR_A', 3)
  await adjust('PAIR_B', 1)
  const a = commands('PAIR_A', 'PAIR_B')
  const b = commands('PAIR_B', 'PAIR_A')
  const [, , correction] = await Promise.all([deliver(a.reserve), deliver(b.reserve), adjust('PAIR_A', -1)])
  assert.equal(correction.status, 201)
  const answers = await Promise.all([replies(a.reserve), replies(b.reserve)])
  assert.deepEqual(answers.map(rows => rows[0].type).sort(), ['StockRejected', 'StockReserved'])
  for (const sku of ['PAIR_A', 'PAIR_B']) assert.equal((await stock(sku)).reserved, 1)
  await Promise.all([deliver(a.undo), deliver(b.undo)])
  for (const sku of ['PAIR_A', 'PAIR_B']) assert.equal((await stock(sku)).reserved, 0)
})

test('losing the result write rolls back stock, movements, inbox and outcome as a unit', async () => {
  await adjust('RETRY', 1)
  const { reserve, orderId } = commands('RETRY')
  await db.query('REVOKE INSERT ON inventory.outbox FROM inventory')
  try {
    await assert.rejects(deliver(reserve), { code: '42501' })
    assert.equal((await stock('RETRY')).reserved, 0)
    for (const table of ['outcomes', 'movements', 'reservations']) {
      assert.equal((await db.query('SELECT 1 FROM inventory.' + table + ' WHERE order_id=$1', [orderId])).rowCount, 0)
    }
  } finally {
    await db.query('GRANT INSERT ON inventory.outbox TO inventory')
  }
  assert.equal(await deliver(reserve), 'processed')
  assert.equal((await stock('RETRY')).reserved, 1)
})

test('movement audit and live reservations reconcile every stock counter', async () => {
  const { rows } = await db.query(`
    SELECT sku FROM inventory.stock s
    WHERE on_hand <> (SELECT sum(delta) FROM inventory.adjustments WHERE sku = s.sku)
      + COALESCE((SELECT sum(on_hand_delta) FROM inventory.movements WHERE sku = s.sku),0)
    OR reserved <> COALESCE((SELECT sum(reserved_delta) FROM inventory.movements WHERE sku = s.sku),0)
    OR reserved <> COALESCE((SELECT sum(qty) FROM inventory.reservation_lines l
      JOIN inventory.reservations r USING (order_id) WHERE l.sku = s.sku AND r.state = 'HELD'),0)`)
  assert.deepEqual(rows, [])
  assert.equal((await db.query("SELECT 1 FROM inventory.reservations WHERE state='PENDING'")).rowCount, 0)
})

test('isolated handler failures quarantine on the fifth rollback and retain a delivery fence', async () => {
  await adjust('POISON', 1)
  const { reserve } = commands('POISON')
  await db.query(`
    CREATE FUNCTION inventory.reject_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture'; END $$;
    CREATE TRIGGER reject_fixture BEFORE INSERT ON inventory.movements
      FOR EACH ROW WHEN (NEW.sku = 'POISON') EXECUTE FUNCTION inventory.reject_fixture()`)
  try {
    for (let i = 1; i <= 4; i++) await assert.rejects(deliver(reserve), { code: 'P0001' })
    assert.equal(await deliver(reserve), 'quarantined')
  } finally {
    await db.query('DROP TRIGGER reject_fixture ON inventory.movements')
  }
  assert.equal(await deliver(reserve), 'duplicate')
  assert.equal((await stock('POISON')).reserved, 0)
  assert.equal((await db.query('SELECT 1 FROM inventory.delivery_failures')).rowCount, 0)
  assert.equal((await db.query("SELECT 1 FROM inventory.quarantine WHERE reason='handler_failed'")).rowCount, 1)
})
