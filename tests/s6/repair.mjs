import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { buy, cancel, get } from '../s5/buyer.mjs'
import { runtime } from '../s4/runtime.mjs'
import { barrier, drained, ordering, payment, ready, signal, stock, stores, until } from './support.mjs'

const { Client } = createRequire(new URL('../../apps/ordering/package.json', import.meta.url))('pg')
const db = runtime('ordering')
const digest = envelope => createHash('sha256').update(envelope).digest()

async function parked(order, type, owner = 'ordering') {
  return until('ten correlated returns', async () => {
    // Only shorten the due interval, never set an attempt or a parking flag.
    const { rows: [row] } = await stores[owner].query(`UPDATE ${owner}.outbox SET due_at=clock_timestamp()
      WHERE envelope::jsonb->>'orderId'=$1 AND route=$2 AND sent_at IS NULL
      RETURNING message_id, envelope, op_id, parked_at, attempts`, [order.id, type + '.v1'])
    if (!row?.parked_at) return
    assert.equal(row.attempts, 10)
    return row
  })
}

async function connectOperator(owner = 'ordering', database = owner) {
  const operator = new Client({ host: 'db', database, user: owner + '_replay',
    ssl: { ca: readFileSync('/run/shop/ca.crt') }, password: readFileSync('/run/shop/' + owner + '.replay', 'utf8').trim(),
    connectionTimeoutMillis: 2000, statement_timeout: 2000 })
  await operator.connect()
  return operator
}

test('repair requires a separate principal, a matching digest and a still-required operation', async () => {
  await ready()
  const operator = await connectOperator()
  const sql = 'SELECT ordering.repair($1,$2,$3,$4) AS result'
  const repair = async (row, action, id = randomUUID(), fingerprint = digest(row.envelope)) =>
    (await operator.query(sql, [id, row.message_id, action, fingerprint])).rows[0].result
  try {
    await assert.rejects(connectOperator('ordering', 'payment'), { code: '42501' })
    await assert.rejects(operator.query('DELETE FROM ordering.repair_audit WHERE false'), { code: '42501' })
    await stock('ROUTE', 2)
    const old = await buy('ROUTE')
    const live = await buy('ROUTE')
    const [a, b] = await Promise.all([parked(old, 'ReserveStock'), parked(live, 'ReserveStock')])
    await assert.rejects(operator.query('UPDATE ordering.outbox SET retired_at=clock_timestamp() WHERE false'), { code: '42501' })
    await assert.rejects(db.run('handler', c => c.query(sql, [randomUUID(), b.message_id, 'RESUME', digest(b.envelope)])), { code: '42501' })
    await assert.rejects(db.transaction(async c => {
      await c.query('UPDATE ordering.outbox SET parked_at=NULL, attempts=0 WHERE message_id=$1', [a.message_id])
      assert.fail('runtime bypassed repair authorization')
    }), { code: '42501' })
    assert.equal(await repair(a, 'RETIRE'), 'DENIED')
    await ordering.query("UPDATE ordering.outbox SET created_at=clock_timestamp()-interval '31 days' WHERE message_id=$1", [b.message_id])
    assert.equal(await repair(b, 'RESUME'), 'DENIED')
    await ordering.query('UPDATE ordering.outbox SET created_at=clock_timestamp() WHERE message_id=$1', [b.message_id])
    assert.equal(await repair(b, 'RESUME', randomUUID(), digest('wrong')), 'DENIED')
    assert.equal((await cancel(old)).status, 202)
    const undo = await parked(old, 'UndoStock')
    assert.equal(await repair(undo, 'RETIRE'), 'DENIED')
    assert.equal(await repair(undo, 'REISSUE'), 'DENIED')
    const saga = async () => (await ordering.query('SELECT * FROM ordering.sagas WHERE order_id=$1', [old.id])).rows[0]
    await until('one fence', async () => (await saga()).payment_safe)
    await ordering.query(`UPDATE ordering.sagas SET compensation_started_at=clock_timestamp()-interval '91 seconds',
      next_check_at=clock_timestamp() WHERE order_id=$1`, [old.id])
    await until('escalation with a parked undo', async () => (await saga()).escalation_at)
    const { escalation_at } = await saga()
    await ordering.query('UPDATE ordering.sagas SET next_check_at=clock_timestamp() WHERE order_id=$1', [old.id])
    await until('subsequent timer check', async () => (await ordering.query(
      'SELECT FROM ordering.sagas WHERE order_id=$1 AND next_check_at>clock_timestamp()', [old.id])).rowCount)
    const pending = await saga()
    assert.deepEqual(pending.escalation_at, escalation_at)
    assert.equal(pending.undo_reissues, 0)
    assert.equal(pending.stock_safe, false)
    assert.equal((await get(old)).body.status, 'COMPENSATING')
    assert.equal((await ordering.query('SELECT FROM ordering.outbox WHERE op_id=$1', [undo.op_id])).rowCount, 1)
    signal('bind-UndoStock')
    await barrier('bound-UndoStock')
    assert.equal(await repair(undo, 'RESUME'), 'RESUMED')
    await until('both fences', async () => (await get(old)).body.status === 'CANCELLED')
    assert.equal(await repair(a, 'RESUME'), 'DENIED')
    assert.equal(await repair(a, 'RETIRE'), 'RETIRED')
    assert.equal(await repair(a, 'RESUME'), 'DENIED')
    signal('bind-ReserveStock')
    await barrier('bound-ReserveStock')
    const id = randomUUID()
    assert.equal(await repair(b, 'RESUME', id), 'RESUMED')
    assert.equal(await repair(b, 'RESUME', id), 'RESUMED')
    assert.equal(await repair(a, 'RETIRE', id), 'DENIED')
    for (const [owner, route] of [['inventory', 'StockReserved'], ['payment', 'PaymentApproved']]) {
      const reply = await parked(live, route, owner)
      const peer = await connectOperator(owner)
      try {
        const repairReply = async action => (await peer.query(`SELECT ${owner}.repair($1,$2,$3,$4) AS outcome`,
          [randomUUID(), reply.message_id, action, digest(reply.envelope)])).rows[0].outcome
        assert.equal(await repairReply('RETIRE'), 'DENIED')
        signal('bind-' + route)
        await barrier('bound-' + route)
        assert.equal(await repairReply('RESUME'), 'RESUMED')
      } finally {
        await peer.end()
      }
    }
    await until('automatic publication', async () => (await get(live)).body.status === 'CONFIRMED' && await drained())
    const { rows } = await ordering.query(`SELECT envelope, retired_at, sent_at FROM ordering.outbox WHERE message_id=ANY($1)
      ORDER BY retired_at NULLS LAST`, [[a.message_id, b.message_id]])
    assert.ok(rows[0].retired_at && !rows[0].sent_at)
    assert.equal(rows[0].envelope, a.envelope)
    assert.ok(!rows[1].retired_at && rows[1].sent_at)
    assert.equal(rows[1].envelope, b.envelope)
    assert.equal((await ordering.query("SELECT 1 FROM ordering.repair_audit WHERE outcome='RESUMED' AND actor='ordering_replay'")).rowCount, 2)
  } finally {
    await operator.end()
  }
})

test('after five unanswered retries only audited reissue can request the same reversal', async () => {
  const operator = await connectOperator()
  try {
    const order = await buy('ROUTE')
    await until('paid order', async () => (await get(order)).body.status === 'CONFIRMED')
    // Hold every reversal reply at its source while the payment transaction commits.
    await payment.query(`
      CREATE FUNCTION payment.delay_test_reply() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.route='PaymentReversed.v1' THEN NEW.due_at := clock_timestamp()+interval '1 hour'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER delay_test_reply BEFORE INSERT ON payment.outbox
      FOR EACH ROW EXECUTE FUNCTION payment.delay_test_reply()`)
    assert.equal((await cancel(order)).status, 202)
    const saga = async () => (await ordering.query('SELECT * FROM ordering.sagas WHERE order_id=$1', [order.id])).rows[0]
    const { reverse_op } = await saga()
    const attempts = async () => (await ordering.query(`SELECT * FROM ordering.outbox WHERE op_id=$1
      AND sent_at IS NOT NULL ORDER BY created_at`, [reverse_op])).rows
    await until('one missing reply', async () => (await saga()).stock_safe && (await attempts()).length === 1)
    const [source] = await attempts()
    const request = (action, id = randomUUID()) => operator.query('SELECT ordering.repair($1,$2,$3,$4) AS outcome',
      [id, source.message_id, action, digest(source.envelope)]).then(result => result.rows[0].outcome)
    assert.equal(await request('RETIRE'), 'DENIED')
    assert.equal(await request('REISSUE'), 'DENIED')
    const age = () => ordering.query(`UPDATE ordering.outbox SET sent_at=clock_timestamp()-interval '16 seconds'
      WHERE op_id=$1 AND sent_at IS NOT NULL`, [reverse_op])
    for (let i = 1; i <= 5; i++) {
      // Advance only the test timestamps. The actual relay must have confirmed each send.
      await age()
      await ordering.query(`UPDATE ordering.sagas SET compensation_started_at=clock_timestamp()-interval '91 seconds',
        next_check_at=clock_timestamp() WHERE order_id=$1`, [order.id])
      await until('another confirmed reissue', async () => (await attempts()).length === i + 1)
    }
    await until('all delayed replies', async () =>
      (await payment.query('SELECT 1 FROM payment.outbox WHERE op_id=$1', [reverse_op])).rowCount === 6)
    assert.equal((await get(order)).body.status, 'COMPENSATING')
    assert.equal((await saga()).reverse_reissues, 5)
    assert.equal(await request('REISSUE'), 'DENIED')
    await age()
    await payment.query('ALTER TABLE payment.outbox DISABLE TRIGGER delay_test_reply')
    const ticket = randomUUID()
    assert.equal(await request('REISSUE', ticket), 'REISSUED')
    assert.equal(await request('REISSUE', ticket), 'REISSUED')
    await until('cancellation after reissue', async () => (await get(order)).body.status === 'CANCELLED')
    assert.equal((await attempts()).length, 7)
    assert.equal(await request('REISSUE'), 'DENIED')
    await payment.query('UPDATE payment.outbox SET due_at=clock_timestamp() WHERE op_id=$1 AND sent_at IS NULL', [reverse_op])
    await until('delivery of delayed duplicates', drained)
    assert.equal((await payment.query("SELECT 1 FROM payment.ledger WHERE order_id=$1 AND effect='REFUND'", [order.id])).rowCount, 1)
    assert.equal((await ordering.query("SELECT 1 FROM ordering.notices WHERE order_id=$1 AND kind='REFUNDED'", [order.id])).rowCount, 1)
    assert.equal((await saga()).review_required, false)
  } finally {
    await operator.end()
  }
})
