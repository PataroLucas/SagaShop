// Offline checks for the three known lab journeys in seed.mjs. This module
// takes owner exports only. It has no connection, replay or cutover authority.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { decode, routes } from '../../packages/contracts/dist/index.js'
import { lineDigest } from '../../apps/ordering/dist/workflow.js'

const hash = text => createHash('sha256').update(text).digest('hex')
const sum = (rows, field) => rows.reduce((total, row) => total + BigInt(row[field]), 0n)
const forOrder = id => row => row.order_id === id

function transport(stores) {
  const pending = new Map()
  for (const [owner, data] of Object.entries(stores)) {
    assert.equal(data.quarantine.length + data.delivery_failures.length, 0)
    for (const row of data.inbox) {
      assert.equal(row.consumer, owner + '.in')
      assert.ok(!pending.has(row.message_id))
      pending.set(row.message_id, row)
    }
  }
  for (const [owner, data] of Object.entries(stores)) {
    for (const row of data.outbox) {
      assert.ok(row.sent_at && !row.parked_at && !row.retired_at && !row.lease_token)
      const receipt = pending.get(row.message_id)
      assert.ok(receipt, 'missing inbox receipt')
      const message = decode({ body: Buffer.from(row.envelope), exchange: owner + '.out',
        routingKey: row.route, queue: receipt.consumer })
      assert.ok(message && message.messageId === row.message_id && message.opId === row.op_id)
      assert.equal(receipt.fingerprint, '\\x' + hash(row.envelope))
      assert.ok(stores.ordering.orders.some(o => o.id === message.orderId))
      const participant = owner === 'ordering' ? routes[message.type][1].split('.')[0] : owner
      const outcome = stores[participant].outcomes.find(r => r.op_id === row.op_id)
      assert.equal(outcome?.order_id, message.orderId)
      if (owner === 'ordering') assert.equal(outcome.verb, message.type)
      else {
        assert.equal(outcome.result_type, message.type)
        assert.deepEqual(message.payload, outcome.result_payload)
      }
      pending.delete(row.message_id)
    }
  }
  assert.equal(pending.size, 0, 'orphan inbox receipt')
}

function checkOrder({ ordering, inventory, payment }, order) {
  const match = forOrder(order.id)
  const saga = ordering.sagas.find(match)
  const sale = order.state === 'CONFIRMED'
  assert.ok(sale || order.state === 'CANCELLED')
  assert.ok(saga && !saga.review_required && !saga.next_check_at)
  assert.equal(saga.target, sale ? null : 'CANCELLED')
  assert.equal(saga.stock_safe, !sale)
  assert.equal(saga.payment_safe, !sale)
  const lines = ordering.order_lines.filter(match).sort((a, b) => Buffer.compare(Buffer.from(a.sku), Buffer.from(b.sku)))
  assert.equal(lines.reduce((n, l) => n + BigInt(l.qty) * BigInt(l.unit_cents), 0n), BigInt(order.total_cents))
  const guard = inventory.reservations.find(match)
  assert.equal(guard?.reserve_op, saga.reserve_op)
  assert.equal(guard.state, sale ? 'COMMITTED' : 'UNDONE')
  assert.equal(guard.line_digest, lineDigest(lines))
  const reserved = inventory.reservation_lines.filter(match)
  assert.equal(reserved.length, lines.length)
  for (const line of lines) {
    assert.equal(reserved.find(row => row.sku === line.sku)?.qty, line.qty)
    const moves = inventory.movements.filter(m => match(m) && m.sku === line.sku)
    const effects = saga.commit_op ? ['COMMIT', 'HOLD'] : ['HOLD', 'RELEASE']
    if (!sale && saga.commit_op) effects.push('RESTOCK')
    assert.deepEqual(moves.map(m => m.effect).sort(), effects)
    for (const move of moves) {
      const expected = { HOLD: [0, line.qty], RELEASE: [0, -line.qty], COMMIT: [-line.qty, -line.qty], RESTOCK: [line.qty, 0] }
      assert.deepEqual([move.on_hand_delta, move.reserved_delta], expected[move.effect])
    }
    assert.equal(sum(moves, 'reserved_delta'), 0n)
    assert.equal(sum(moves, 'on_hand_delta'), sale ? -BigInt(line.qty) : 0n)
  }

  const paid = payment.payments.find(match)
  assert.equal(paid?.state, sale ? 'APPROVED' : 'REVERSED')
  assert.equal(paid.amount_cents, order.total_cents)
  assert.equal(paid.currency, order.currency)
  const ledger = payment.ledger.filter(match)
  const refund = !sale && Boolean(paid.decision_id)
  assert.deepEqual(ledger.map(row => row.effect).sort(), refund ? ['CHARGE', 'REFUND'] : sale ? ['CHARGE'] : [])
  assert.ok(ledger.every(row => row.amount_cents === order.total_cents && row.currency === order.currency))
  const approval = ordering.observations.find(o => match(o) && o.result_type === 'PaymentApproved')
  assert.equal(approval?.semantic_fields.decisionId ?? null, paid.decision_id)
  const notices = []
  if (sale || saga.commit_op) notices.push('ORDER_CONFIRMED', 'PAYMENT_CONFIRMED')
  if (!sale) notices.push('ORDER_CANCELLED')
  if (refund) notices.push('REFUNDED')
  assert.deepEqual(ordering.notices.filter(match).map(n => n.kind).sort(), notices.sort())

  const operations = [saga.reserve_op, saga.charge_op, saga.commit_op, saga.undo_op, saga.reverse_op].filter(Boolean)
  const outcomes = [...inventory.outcomes, ...payment.outcomes].filter(match)
  const observations = ordering.observations.filter(match)
  for (const rows of [outcomes, observations]) assert.deepEqual(rows.map(r => r.op_id).sort(), operations.toSorted())
  for (const result of outcomes) {
    const fact = observations.find(row => row.op_id === result.op_id)
    assert.equal(fact.result_type, result.result_type)
    const payload = { ...result.result_payload }
    // Ordering canonicalizes fractional seconds before retaining observations.
    if (payload.heldUntil) payload.heldUntil = payload.heldUntil.replace(/(\.\d*?)0+Z$/, '$1Z').replace('.Z', 'Z')
    assert.deepEqual(fact.semantic_fields, payload)
    assert.ok(ordering.outbox.some(row => row.op_id === result.op_id))
    assert.ok([...payment.outbox, ...inventory.outbox].some(row => row.message_id === fact.first_message_id && row.op_id === result.op_id))
  }
}

export function reconcile(retained, candidate) {
  for (const owner of ['ordering', 'inventory', 'payment']) {
    assert.equal(hash(JSON.stringify(candidate[owner])), hash(JSON.stringify(retained[owner])), owner + ' snapshot mismatch')
  }
  transport(candidate)
  const { ordering, inventory, payment } = candidate
  const ids = ordering.orders.map(order => order.id).sort()
  assert.ok(ids.length)
  for (const guards of [ordering.sagas, inventory.reservations, payment.payments]) {
    assert.deepEqual(guards.map(row => row.order_id).sort(), ids)
  }
  for (const order of ordering.orders) checkOrder(candidate, order)
  for (const item of inventory.stock) {
    const same = row => row.sku === item.sku
    const movements = inventory.movements.filter(same)
    assert.equal(BigInt(item.on_hand), sum(inventory.adjustments.filter(same), 'delta') + sum(movements, 'on_hand_delta'))
    assert.equal(sum(movements, 'reserved_delta'), 0n)
    assert.equal(item.reserved, 0)
  }
  const confirmed = ordering.orders.filter(order => order.state === 'CONFIRMED')
  const net = payment.ledger.reduce((n, row) => n + BigInt(row.amount_cents) * (row.effect === 'CHARGE' ? 1n : -1n), 0n)
  assert.equal(net, sum(confirmed, 'total_cents'))
  return { confirmed: confirmed.length, cancelled: ids.length - confirmed.length }
}
