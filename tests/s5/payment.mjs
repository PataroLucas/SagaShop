import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { observer } from '../s3/support.mjs'
import { runtime } from '../s4/runtime.mjs'
import { handle } from '../../apps/payment/dist/payment.js'

const db = runtime('payment')
const audit = observer('payment')
const money = { amountCents: 15990, currency: 'BRL' }
function command(type, orderId = randomUUID()) {
  return { orderId, correlationId: orderId, schemaVersion: 1, type, producer: 'ordering', messageId: randomUUID(),
    opId: randomUUID(), causationId: randomUUID(), occurredAt: new Date().toISOString(), payload: money }
}
const fresh = message => ({ ...message, messageId: randomUUID() })
const deliver = (message, consumer = handle) => consumer(db, { queue: 'payment.in', exchange: 'ordering.out',
  routingKey: message.type + '.v1', body: Buffer.from(JSON.stringify(message)) })
async function replies({ opId }) {
  return (await audit.query('SELECT envelope FROM payment.outbox WHERE op_id = $1', [opId]))
    .rows.map(row => JSON.parse(row.envelope))
}
async function ledger({ orderId }) {
  return (await audit.query('SELECT effect, amount_cents::int AS cents FROM payment.ledger WHERE order_id = $1 ORDER BY effect',
    [orderId])).rows
}

test('a lost approval and a lost ACK replay the same decision with a single charge', async () => {
  const auth = command('AuthorizePayment')
  assert.equal(await deliver(auth), 'processed')
  assert.equal(await deliver(auth), 'duplicate')
  assert.equal(await deliver(fresh(auth)), 'processed')
  const results = await replies(auth)
  assert.equal(results.length, 2)
  const [a, b] = results
  assert.equal(a.type, 'PaymentApproved')
  assert.ok(a.payload.decisionId)
  assert.deepEqual(a.payload, { ...money, decisionId: a.payload.decisionId })
  assert.deepEqual(b.payload, a.payload)
  assert.equal(a.occurredAt, b.occurredAt)
  assert.notEqual(a.messageId, b.messageId)
  assert.deepEqual(await ledger(auth), [{ effect: 'CHARGE', cents: 15990 }])
})

test('concurrent reversals refund once and never change the original approval', async () => {
  const auth = command('AuthorizePayment')
  const reverse = command('ReversePayment', auth.orderId)
  await Promise.all([deliver(auth), deliver(fresh(auth))])
  assert.deepEqual(await Promise.all([deliver(reverse), deliver(fresh(reverse))]), ['processed', 'processed'])
  assert.deepEqual((await replies(reverse)).map(row => row.payload.effect), ['REFUNDED', 'REFUNDED'])
  await deliver(fresh(auth))
  const approvals = await replies(auth)
  assert.equal(new Set(approvals.map(row => row.payload.decisionId)).size, 1)
  assert.equal(approvals.length, 3)
  assert.deepEqual(await ledger(auth), [{ effect: 'CHARGE', cents: 15990 }, { effect: 'REFUND', cents: 15990 }])
})

test('reverse first fences even a delayed authorization', async () => {
  const reverse = command('ReversePayment')
  const auth = command('AuthorizePayment', reverse.orderId)
  await deliver(reverse)
  await deliver(auth)
  assert.deepEqual((await replies(reverse))[0].payload, { ...money, effect: 'NONE' })
  assert.deepEqual((await replies(auth))[0].payload, { ...money, reason: 'FENCED' })
  assert.deepEqual(await ledger(auth), [])
})

test('only a private simulator decision can decline, replay ignores a new decision', async () => {
  const auth = command('AuthorizePayment')
  const { simulator } = await import('../../apps/payment/dist/payment.js')
  await deliver(auth, simulator(id => id !== auth.orderId))
  await deliver(fresh(auth))
  const reverse = command('ReversePayment', auth.orderId)
  await deliver(reverse)
  assert.deepEqual((await replies(auth)).map(row => row.payload.reason), ['DECLINED', 'DECLINED'])
  assert.equal((await replies(reverse))[0].payload.effect, 'NONE')
  assert.deepEqual(await ledger(auth), [])
})

test('changed messages, wrong money, invalid routes and reused operations cannot alter the ledger', async () => {
  const auth = command('AuthorizePayment')
  await deliver({ ...auth, payload: { ...money, decline: true } })
  assert.equal(await deliver(auth), 'quarantined')
  assert.equal(await deliver({ ...fresh(auth), opId: randomUUID() }), 'quarantined')
  assert.equal(await deliver({ ...command('AuthorizePayment'), opId: auth.opId }), 'quarantined')
  assert.equal(await deliver({ ...command('ReversePayment', auth.orderId),
    payload: { ...money, amountCents: 1 } }), 'quarantined')
  assert.equal(await deliver(command('UndoStock')), 'quarantined')
  assert.deepEqual(await ledger(auth), [{ effect: 'CHARGE', cents: 15990 }])
  assert.equal((await audit.query('SELECT 1 FROM payment.quarantine')).rowCount, 5)
})

test('an outbox failure rolls back inbox, decision and ledger, then redelivery succeeds', async () => {
  const auth = command('AuthorizePayment')
  await audit.query('ALTER TABLE payment.outbox ADD CONSTRAINT interrupt CHECK (false) NOT VALID')
  try {
    await assert.rejects(deliver(auth), { code: '23514' })
    assert.deepEqual(await ledger(auth), [])
    assert.deepEqual(await replies(auth), [])
    assert.equal((await audit.query('SELECT 1 FROM payment.payments WHERE order_id=$1', [auth.orderId])).rowCount, 0)
  } finally {
    await audit.query('ALTER TABLE payment.outbox DROP CONSTRAINT interrupt')
  }
  assert.equal(await deliver(auth), 'processed')
  assert.deepEqual(await ledger(auth), [{ effect: 'CHARGE', cents: 15990 }])
  assert.equal((await audit.query('SELECT 1 FROM payment.delivery_failures')).rowCount, 0)
})
