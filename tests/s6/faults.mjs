import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { publisher, events, receipt } from './probe.mjs'
import { test } from 'node:test'
import { buy, get } from '../s5/buyer.mjs'
import { barrier, drained, ordering, payment, ready, signal, stock, until } from './support.mjs'

async function confirmed(order) {
  await until('confirmed order', async () => (await get(order)).body.status === 'CONFIRMED')
  await until('sent marks', drained, 25000)
  const { rows: [entry] } = await payment.query(`SELECT count(*)::int AS entries, sum(amount_cents)::int AS charged
    FROM payment.ledger WHERE order_id=$1`, [order.id])
  assert.deepEqual(entry, { entries: 1, charged: 5 })
  const command = await receipt(order)
  assert.equal((await payment.query('SELECT 1 FROM payment.inbox WHERE message_id=$1', [command.message_id])).rowCount, 1)
  assert.equal((await payment.query('SELECT 1 FROM payment.outbox WHERE envelope::jsonb->>\'orderId\'=$1', [order.id])).rowCount, 1)
  assert.equal((await ordering.query('SELECT 1 FROM ordering.notices WHERE order_id=$1', [order.id])).rowCount, 2)
  assert.equal((await payment.query('SELECT 1 FROM payment.delivery_failures')).rowCount, 0)
  return events().filter(e => e.id === command.message_id && e.kind === 'received')
}

test('the consumer retries one proven serialization rollback without redelivery', async () => {
  await ready()
  await stock('CUT', 10)
  await payment.query(`
    CREATE SEQUENCE payment.retry_once;
    GRANT USAGE ON SEQUENCE payment.retry_once TO payment;
    CREATE FUNCTION payment.first_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('payment.retry_once')=1 THEN RAISE EXCEPTION 'Injected rollback' USING ERRCODE='40001'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER first_write BEFORE INSERT ON payment.ledger FOR EACH ROW EXECUTE FUNCTION payment.first_write()`)
  assert.equal((await confirmed(await buy('CUT'))).length, 1)
  assert.equal((await payment.query('SELECT last_value FROM payment.retry_once')).rows[0].last_value, '2')
})

for (const phase of ['before-commit', 'before-ack', 'during-ack', 'after-confirm']) {
  test('kill Payment at ' + phase + ' and recover without a second effect', async t => {
    signal('arm-' + phase)
    const order = await buy('CUT')
    await barrier('stopped-' + phase)
    const command = await receipt(order)
    const expected = phase === 'before-commit' ? 0 : 1
    assert.equal((await payment.query('SELECT 1 FROM payment.ledger WHERE order_id=$1', [order.id])).rowCount, expected)
    assert.equal((await payment.query('SELECT 1 FROM payment.inbox WHERE message_id=$1', [command.message_id])).rowCount, expected)
    const { rows } = await payment.query("SELECT * FROM payment.outbox WHERE envelope::jsonb->>'orderId'=$1", [order.id])
    assert.equal(rows.length, expected)
    if (phase === 'after-confirm') {
      assert.ok(rows[0].lease_token)
      assert.equal(rows[0].sent_at, null)
    }
    signal('resume-' + phase)
    await barrier('started-' + phase)
    const deliveries = await confirmed(order)
    if (phase === 'before-commit' || phase === 'before-ack') assert.ok(deliveries.some(e => e.redelivered))
    if (phase === 'after-confirm') {
      const publishes = events().filter(e => e.id === rows[0].message_id && e.kind === 'published')
      assert.equal(publishes.length, 2)
      assert.equal(publishes[0].digest, publishes[1].digest)
    }
    t.diagnostic(JSON.stringify({ phase, deliveries: deliveries.length }))
  })
}

test('lost commit response closes intake and redelivers a committed command', async () => {
  signal('arm-ambiguous')
  const order = await buy('CUT')
  await barrier('lost-response')
  const command = await receipt(order)
  await until('ACK of the redelivery', () => events().some(e => e.id === command.message_id && e.kind === 'acked'))
  const deliveries = await confirmed(order)
  assert.ok(deliveries.some(e => e.redelivered))
})

test('lost publisher confirm reclaims the lease with the original bytes', async () => {
  signal('arm-drop-confirm')
  const order = await buy('CUT')
  await barrier('dropped-confirm')
  await confirmed(order)
  const { rows: [reply] } = await payment.query("SELECT message_id FROM payment.outbox WHERE envelope::jsonb->>'orderId'=$1", [order.id])
  const published = events().filter(e => e.kind === 'published' && e.id === reply.message_id)
  assert.equal(published.length, 2)
  assert.equal(published[0].digest, published[1].digest)
})

test('invalid delivery waits for durable quarantine before ACK', async () => {
  const model = await publisher()
  const block = await payment.connect()
  const body = Buffer.from('{"schemaVersion":0}')
  const hash = createHash('sha256').update(body).digest()
  const id = randomUUID()
  try {
    const channel = await model.createConfirmChannel()
    await block.query('BEGIN')
    await block.query('LOCK TABLE payment.quarantine IN ACCESS EXCLUSIVE MODE')
    channel.publish('ordering.out', 'AuthorizePayment.v1', body, { messageId: id, persistent: true, mandatory: true })
    await channel.waitForConfirms()
    await until('consumer blocked at quarantine', async () => (await payment.query(
      'SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [block.processID])).rowCount)
    assert.ok(!events().some(e => e.kind === 'acked' && e.id === id))
  } finally {
    await block.query('ROLLBACK')
    block.release()
    await model.close()
  }
  await until('ACK of isolated message', () => events().some(e => e.kind === 'acked' && e.id === id))
  assert.equal((await payment.query("SELECT FROM payment.quarantine WHERE digest=$1 AND reason='invalid_delivery'", [hash])).rowCount, 1)
})
