import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { call, newBuyer, observer, staff } from '../s3/support.mjs'
import { runtime } from '../s4/runtime.mjs'
import { buy, cancel, get, notices } from './buyer.mjs'
import { handle } from '../../apps/ordering/dist/results.js'
import { handle as reserve } from '../../apps/inventory/dist/reservations.js'
import { simulator } from '../../apps/payment/dist/payment.js'
import { sweep } from '../../apps/ordering/dist/timers.js'

const db = observer('ordering')
const ordering = runtime('ordering')
async function saga(order) {
  return (await db.query('SELECT * FROM ordering.sagas WHERE order_id=$1', [order.id])).rows[0]
}
async function intent(order, type) {
  const { rows } = await db.query(`SELECT envelope FROM ordering.outbox
    WHERE route=$1 AND envelope::jsonb->>'orderId'=$2 ORDER BY created_at`, [type + '.v1', order.id])
  return rows.map(row => JSON.parse(row.envelope))
}
async function reply(order, verb, type, fields = {}) {
  const [command] = await intent(order, verb)
  const { lineDigest, reserveOpId } = command.payload
  const base = lineDigest ? { lineDigest, ...(type === 'StockCommitted' && { reserveOpId }) } : command.payload
  return { ...command, messageId: randomUUID(), type, producer: lineDigest ? 'inventory' : 'payment',
    causationId: command.messageId, payload: { ...base, ...fields } }
}
const deliver = (message, service = ordering) => handle(service, { exchange: message.producer + '.out',
  routingKey: message.type + '.v1', queue: 'ordering.in', body: Buffer.from(JSON.stringify(message)) })
const fresh = message => ({ ...message, messageId: randomUUID() })
const hold = order => reply(order, 'ReserveStock', 'StockReserved', { heldUntil: new Date(Date.now() + 60000).toISOString() })
const approval = order => reply(order, 'AuthorizePayment', 'PaymentApproved', { decisionId: randomUUID() })
const kinds = async order => (await notices(order)).body.items.map(row => row.kind).sort()

test('only exact approval followed by matching allocation confirms and notifies once', async () => {
  const order = await buy()
  const reserved = await hold(order)
  assert.equal(await deliver(reserved), 'processed')
  assert.equal(await deliver(reserved), 'duplicate')
  await deliver(fresh(reserved))
  assert.equal((await get(order)).body.status, 'AUTHORIZING')
  const commands = await intent(order, 'AuthorizePayment')
  assert.equal(commands.length, 1)
  assert.deepEqual(commands[0].payload, { amountCents: 123, currency: 'BRL' })
  await deliver(await approval(order))
  assert.deepEqual(await kinds(order), [])
  assert.equal((await get(order)).body.status, 'COMMITTING')
  const committed = await reply(order, 'CommitStock', 'StockCommitted')
  await Promise.all([deliver(committed), deliver(fresh(committed))])
  const { body } = await get(order)
  assert.equal(body.status, 'CONFIRMED')
  assert.equal(body.version, 4)
  assert.equal(body.totalCents, 123)
  assert.equal(body.lines[0].lineCents, 123)
  assert.equal((await saga(order)).next_check_at, null)
  assert.deepEqual(await kinds(order), ['ORDER_CONFIRMED', 'PAYMENT_CONFIRMED'])
})

const undo = (order, priorState, effect = 'NONE') => reply(order, 'UndoStock', 'StockUndone',
  { effect, ...(priorState && { priorState }) })
const reversed = (order, effect = 'NONE') => reply(order, 'ReversePayment', 'PaymentReversed', { effect })

test('only the owner can cancel, two fences finish once and an early undo blocks resurrection', async () => {
  const order = await buy()
  const foreign = { ...order, token: newBuyer() }
  assert.equal((await get(foreign)).status, 404)
  assert.equal((await cancel(foreign)).status, 404)
  const key = randomUUID()
  const accepted = await cancel(order, key)
  assert.equal(accepted.status, 202)
  assert.equal(accepted.location, order.location)
  assert.equal((await intent(order, 'ReversePayment')).length, 1)
  const stock = await undo(order, 'ABSENT')
  await deliver(stock)
  assert.equal((await get(order)).body.status, 'COMPENSATING')
  const payment = await reversed(order)
  await Promise.all([deliver(payment), deliver(fresh(payment))])
  assert.equal((await get(order)).body.status, 'CANCELLED')
  assert.deepEqual(await cancel(order, key), accepted)
  assert.deepEqual(await cancel(order), accepted)
  assert.deepEqual(await kinds(order), ['ORDER_CANCELLED'])
  assert.deepEqual(await kinds(foreign), [])
  assert.equal((await cancel(await buy('Z', order.token), key)).body.code, 'key_conflict')
  const late = await reply(order, 'ReserveStock', 'StockRejected', { reason: 'FENCED' })
  assert.equal(await deliver(late), 'processed')
  assert.equal((await saga(order)).review_required, false)
  assert.equal(await deliver(await hold(order)), 'quarantined')
  assert.equal((await saga(order)).review_required, true)
  assert.equal((await get(order)).body.status, 'CANCELLED')
  assert.deepEqual(await intent(order, 'AuthorizePayment'), [])
})

test('expiry before reserve starts failure and a legacy NONE waits for corroboration', async () => {
  const order = await buy()
  await deliver(await reply(order, 'ReserveStock', 'StockExpired', { expiredAt: new Date().toISOString() }))
  await deliver(await hold(order))
  await deliver(await reversed(order))
  await deliver(await undo(order))
  assert.deepEqual(await intent(order, 'AuthorizePayment'), [])
  assert.equal((await get(order)).body.reason, 'STOCK_EXPIRED')
  assert.equal((await get(order)).body.status, 'FAILED')
  assert.equal((await cancel(order)).body.code, 'already_failing')
  assert.deepEqual(await kinds(order), [])

  const uncertain = await buy()
  await cancel(uncertain)
  await deliver(await undo(uncertain))
  await deliver(await reversed(uncertain))
  assert.equal((await saga(uncertain)).stock_safe, false)
  assert.equal((await get(uncertain)).body.status, 'COMPENSATING')
  await deliver(await reply(uncertain, 'ReserveStock', 'StockRejected', { reason: 'SHORTAGE' }))
  assert.equal((await get(uncertain)).body.status, 'CANCELLED')
})

test('late payment, alternative IDs and contradictory reversal survive consumer restart', async () => {
  const order = await buy()
  await deliver(await hold(order))
  const success = await approval(order)
  await cancel(order)
  await deliver(success)
  const restarted = runtime('ordering')
  await deliver(fresh(success), restarted)
  assert.deepEqual(await intent(order, 'CommitStock'), [])
  assert.equal(await deliver(await reversed(order), restarted), 'quarantined')
  assert.equal((await saga(order)).payment_safe, false)
  await deliver(await undo(order, 'HELD', 'RELEASED'))
  await deliver(await reversed(order, 'REFUNDED'))
  assert.equal((await saga(order)).review_required, true)
  assert.equal((await get(order)).body.status, 'COMPENSATING')
  assert.equal((await db.query('SELECT 1 FROM ordering.observations WHERE order_id=$1 AND op_id=$2',
    [order.id, success.opId])).rowCount, 1)
})

test('after a refund and restock, delayed positive results never reopen a cancelled order', async () => {
  const order = await buy()
  await deliver(await hold(order))
  await deliver(await approval(order))
  await cancel(order)
  await deliver(await reversed(order, 'REFUNDED'))
  await deliver(await undo(order, 'COMMITTED', 'RESTOCKED'))
  assert.equal(await deliver(await reply(order, 'CommitStock', 'StockCommitted')), 'processed')
  assert.equal((await get(order)).body.status, 'CANCELLED')
  assert.deepEqual(await kinds(order), ['ORDER_CANCELLED', 'REFUNDED'])

  const next = await buy()
  await deliver(await hold(next))
  await cancel(next)
  await deliver(await reversed(next, 'REFUNDED'))
  await deliver(await undo(next, 'EXPIRED'))
  assert.equal(await deliver(await approval(next)), 'processed')
  assert.equal((await saga(next)).review_required, false)
  assert.deepEqual(await intent(next, 'CommitStock'), [])
})

async function due(order, extra = '') {
  await db.query('UPDATE ordering.sagas SET next_check_at=clock_timestamp()' + extra + ' WHERE order_id=$1', [order.id])
}

test('a cancellation crossing the locked deadline commits failure and replayable 409', async () => {
  const order = await buy()
  const key = randomUUID()
  const blocker = await db.connect()
  let waiting
  try {
    await blocker.query('BEGIN')
    await blocker.query('SELECT id FROM ordering.orders WHERE id=$1 FOR UPDATE', [order.id])
    await db.query("UPDATE ordering.sagas SET deadline=clock_timestamp()+interval '180ms' WHERE order_id=$1", [order.id])
    waiting = cancel(order, key)
    const end = performance.now() + 400
    let blocked = false
    while (performance.now() < end) {
      const { rows: [decision] } = await db.query(`
        SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting,
          clock_timestamp() >= deadline AS expired FROM ordering.sagas WHERE order_id=$2`,
      [blocker.processID, order.id])
      if (decision.expired) break
      if (decision.waiting) blocked = true
      await delay(5)
    }
    assert.ok(blocked, 'cancellation must wait on the order before the deadline')
  } finally {
    await blocker.query('ROLLBACK')
    blocker.release()
  }
  const failure = await waiting
  assert.equal(failure.status, 409)
  assert.equal(failure.body.code, 'already_failing')
  assert.equal((await get(order)).body.reason, 'DEADLINE')
  await deliver(await reversed(order))
  await deliver(await undo(order, 'ABSENT'))
  assert.equal((await get(order)).body.status, 'FAILED')
  assert.deepEqual(await cancel(order, key), failure)
})

test('concurrent scanners preserve unsent undo, escalate once and retry only after a confirmed send', async () => {
  const order = await buy()
  await due(order, ', deadline=clock_timestamp()')
  await Promise.all([sweep(ordering), sweep(ordering)])
  assert.equal((await get(order)).body.reason, 'DEADLINE')
  const [reverse] = await intent(order, 'ReversePayment')
  assert.ok(reverse)
  await deliver(await undo(order, 'ABSENT'))
  await due(order, ", compensation_started_at=clock_timestamp()-interval '91 seconds'")
  await db.query('UPDATE ordering.outbox SET parked_at=clock_timestamp() WHERE op_id=$1', [reverse.opId])
  await sweep(ordering)
  const escalated = await saga(order)
  assert.ok(escalated.escalation_at)
  assert.ok(escalated.next_check_at)
  assert.equal(escalated.reverse_reissues, 0)
  await db.query('UPDATE ordering.outbox SET parked_at=NULL,sent_at=clock_timestamp() WHERE op_id=$1', [reverse.opId])
  await due(order)
  await sweep(ordering)
  assert.equal((await saga(order)).reverse_reissues, 0)
  const rival = runtime('ordering')
  for (let i = 1; i <= 5; i++) {
    await db.query("UPDATE ordering.outbox SET sent_at=clock_timestamp()-interval '16 seconds' WHERE op_id=$1", [reverse.opId])
    await due(order)
    await Promise.all([sweep(ordering), sweep(rival)])
    assert.equal((await saga(order)).reverse_reissues, i)
  }
  const attempts = await intent(order, 'ReversePayment')
  assert.equal(attempts.length, 6)
  assert.equal(new Set(attempts.map(row => row.messageId)).size, 6)
  assert.deepEqual([...new Set(attempts.map(row => row.opId))], [reverse.opId])
  assert.equal((await saga(order)).next_check_at, null)
  assert.deepEqual((await saga(order)).escalation_at, escalated.escalation_at)
  assert.equal((await get(order)).body.status, 'COMPENSATING')
  await deliver(await reversed(order))
  assert.equal((await get(order)).body.status, 'FAILED')
})

const payments = observer('payment')
const inventory = observer('inventory')
const paymentWorker = runtime('payment')
const stockWorker = runtime('inventory')

// Drive the actual participants manually so the fixture can lose or delay just one reply.
async function execute(order, type, approve = true) {
  const [command] = await intent(order, type)
  const isStock = type.endsWith('Stock')
  const handler = isStock ? reserve : simulator(id => id !== order.id || approve)
  const disposition = await handler(isStock ? stockWorker : paymentWorker, {
    queue: isStock ? 'inventory.in' : 'payment.in', exchange: 'ordering.out',
    routingKey: type + '.v1', body: Buffer.from(JSON.stringify(command)),
  })
  assert.equal(disposition, 'processed')
  const result = await (isStock ? inventory : payments).query(
    'SELECT envelope FROM ' + (isStock ? 'inventory' : 'payment') + '.outbox WHERE op_id=$1', [command.opId])
  assert.equal(result.rowCount, 1)
  return JSON.parse(result.rows[0].envelope)
}

for (const approve of [false, true]) {
  test(approve ? 'lost approval reaches deadline, refunds and ignores delayed success' :
    'decline releases the hold without payment or notification', async () => {
    const sku = approve ? 'LOST' : 'DECLINE'
    const received = await call('inventory', '/v1/admin/stock/' + sku + '/adjustments',
      { token: staff, key: randomUUID(), body: { reason: 'RECEIPT', delta: 1 } })
    assert.equal(received.status, 201)
    const order = await buy(sku)
    await deliver(await execute(order, 'ReserveStock'))
    const decision = await execute(order, 'AuthorizePayment', approve)
    if (approve) {
      await due(order, ', deadline=clock_timestamp()')
      await sweep(ordering)
    } else await deliver(decision)
    assert.equal((await get(order)).body.reason, approve ? 'DEADLINE' : 'PAYMENT_DECLINED')
    await deliver(await execute(order, 'ReversePayment'))
    assert.equal((await get(order)).body.status, 'COMPENSATING')
    await deliver(await execute(order, 'UndoStock'))
    if (approve) await deliver(decision)
    assert.equal((await get(order)).body.status, 'FAILED')
    assert.deepEqual(await kinds(order), approve ? ['REFUNDED'] : [])
    assert.equal((await saga(order)).review_required, false)
    assert.deepEqual(await intent(order, 'CommitStock'), [])
    const ledger = await payments.query('SELECT effect FROM payment.ledger WHERE order_id=$1 ORDER BY effect', [order.id])
    assert.deepEqual(ledger.rows.map(row => row.effect), approve ? ['CHARGE', 'REFUND'] : [])
    const stock = await call('inventory', '/v1/admin/stock/' + sku, { token: staff })
    assert.equal(stock.body.reserved, 0)
    assert.equal(stock.body.onHand, 1)
  })
}

test('missing acknowledged hold and conflicting prior state freeze finalization', async () => {
  const order = await buy()
  await deliver(await hold(order))
  await cancel(order)
  assert.equal(await deliver(await undo(order, 'ABSENT')), 'quarantined')
  await deliver(await reversed(order))
  assert.equal((await saga(order)).review_required, true)
  assert.equal((await saga(order)).stock_safe, false)
  assert.equal((await get(order)).body.status, 'COMPENSATING')

  const next = await buy()
  await deliver(await hold(next))
  await deliver(await approval(next))
  assert.equal(await deliver(await reply(next, 'CommitStock', 'StockCommitRejected', { reason: 'ABSENT' })), 'quarantined')
  assert.equal((await get(next)).body.reason, 'STOCK_COMMIT_REJECTED')
  assert.equal((await intent(next, 'ReversePayment')).length, 1)
  assert.equal((await saga(next)).review_required, true)
})

test('forgeries, altered delivery bytes and unissued operations never advance the order', async () => {
  for (const kind of ['money', 'future', 'reuse', 'digest', 'reference']) {
    const order = await buy()
    const reserved = await hold(order)
    let bad = reserved
    if (kind === 'digest') bad.payload.lineDigest = '0'.repeat(64)
    else if (kind === 'future') bad.opId = randomUUID()
    else {
      await deliver(reserved)
      if (kind === 'money') {
        bad = await approval(order)
        bad.payload.amountCents++
      } else if (kind === 'reference') {
        await deliver(await approval(order))
        bad = await reply(order, 'CommitStock', 'StockCommitted', { reserveOpId: randomUUID() })
      } else bad = { ...reserved, causationId: randomUUID() }
    }
    assert.equal(await deliver(bad), 'quarantined')
    assert.ok((await saga(order)).review_required)
    if (kind === 'money') await deliver(await approval(order))
    if (kind !== 'reference') assert.deepEqual(await intent(order, 'CommitStock'), [])
    assert.deepEqual(await kinds(order), [])
  }
})

test('a notice failure rolls back confirmation, observations and inbox before redelivery', async () => {
  const order = await buy()
  await deliver(await hold(order))
  await deliver(await approval(order))
  const committed = await reply(order, 'CommitStock', 'StockCommitted')
  await db.query("ALTER TABLE ordering.notices ADD CONSTRAINT interrupt CHECK (kind <> 'ORDER_CONFIRMED') NOT VALID")
  try {
    await assert.rejects(deliver(committed), { code: '23514' })
    assert.equal((await get(order)).body.status, 'COMMITTING')
    assert.deepEqual(await kinds(order), [])
  } finally {
    await db.query('ALTER TABLE ordering.notices DROP CONSTRAINT interrupt')
  }
  assert.equal(await deliver(committed), 'processed')
  assert.deepEqual(await kinds(order), ['ORDER_CONFIRMED', 'PAYMENT_CONFIRMED'])
})

test('a busy expired order does not stall another due order', async () => {
  const busy = await buy()
  const free = await buy()
  await due(busy, ', deadline=clock_timestamp()')
  await due(free, ', deadline=clock_timestamp()')
  const blocker = await db.connect()
  try {
    await blocker.query('BEGIN')
    await blocker.query('SELECT id FROM ordering.orders WHERE id=$1 FOR UPDATE', [busy.id])
    await sweep(ordering)
    assert.equal((await get(free)).body.reason, 'DEADLINE')
  } finally {
    await blocker.query('ROLLBACK')
    blocker.release()
  }
  await sweep(ordering)
  assert.equal((await get(busy)).body.reason, 'DEADLINE')
})

test('a missing approval in a damaged fixture cannot confirm an allocation', async () => {
  const order = await buy()
  await deliver(await hold(order))
  await deliver(await approval(order))
  await db.query("DELETE FROM ordering.observations WHERE order_id=$1 AND result_type='PaymentApproved'", [order.id])
  assert.equal(await deliver(await reply(order, 'CommitStock', 'StockCommitted')), 'quarantined')
  assert.equal((await saga(order)).review_required, true)
  assert.deepEqual(await kinds(order), [])
  assert.notEqual((await get(order)).body.status, 'CONFIRMED')
})

test('a pending payment intent sheds new orders but permits checkout replay and cancellation', async () => {
  const order = await buy()
  await deliver(await hold(order))
  const attempt = { token: order.token, key: order.key, body: { quoteId: order.quoteId } }
  const { charge_op } = await saga(order)
  await db.query("UPDATE ordering.outbox SET created_at=clock_timestamp()-interval '31 seconds' WHERE op_id=$1", [charge_op])
  try {
    assert.equal((await call('ordering', '/v1/orders', { ...attempt, key: randomUUID() })).status, 503)
    assert.equal((await call('ordering', '/v1/orders', attempt)).location, order.location)
    assert.equal((await cancel(order)).status, 202)
  } finally {
    await db.query("UPDATE ordering.outbox SET sent_at=clock_timestamp() WHERE op_id=$1", [charge_op])
  }
})

test('an ambiguous legacy undo escalates without reissue and accepts late proof', async () => {
  const order = await buy()
  await cancel(order)
  await deliver(await reversed(order))
  await deliver(await undo(order))
  await due(order, ", compensation_started_at=clock_timestamp()-interval '91 seconds'")
  await sweep(ordering)
  const pending = await saga(order)
  assert.ok(pending.escalation_at)
  assert.equal(pending.undo_reissues, 0)
  assert.equal(pending.next_check_at, null)
  assert.equal(pending.stock_safe, false)
  await deliver(await reply(order, 'ReserveStock', 'StockExpired', { expiredAt: new Date().toISOString() }))
  assert.equal((await get(order)).body.status, 'CANCELLED')
})

test('cancellation keeps a place in the lookup queue and the probe has independent capacity', async () => {
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  const active = ordering.run('lookup', async () => { entered.resolve(); await gate.promise })
  await entered.promise
  const sequence = []
  const lookups = Array.from({ length: 15 }, () => ordering.run('lookup', async () => { sequence.push('lookup') }))
  try {
    await assert.rejects(ordering.run('lookup', async () => {}), { code: 'retry_later' })
    await ordering.run('probe', async client => client.query('SELECT 1'))
  } finally {
    gate.resolve()
  }
  const cancel = ordering.run('cancel', async () => { sequence.push('cancel') })
  await Promise.all([active, cancel, ...lookups])
  assert.equal(sequence.length, 16)
  assert.ok(sequence.indexOf('cancel') <= 1)
})

test('equivalent UUID casing resolves the same owner, order and cancellation key', async () => {
  const order = await buy()
  const upper = { ...order, location: '/v1/orders/' + order.id.toUpperCase() }
  const key = randomUUID()
  assert.deepEqual(await get(upper), await get(order))
  assert.deepEqual(await cancel(upper, key), await cancel(order, key))
})
