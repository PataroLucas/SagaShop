import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { handle as inventory } from '../../apps/inventory/dist/reservations.js'
import { handle as ordering } from '../../apps/ordering/dist/results.js'
import { handle as payment } from '../../apps/payment/dist/payment.js'
import { deliver, snapshot, stores } from './copies.mjs'
import { reconcile } from './reconcile.mjs'

test('stale stores and incomplete evidence block the recovery check', async () => {
  const retained = await stores('')
  const restored = await stores('copy_')
  const stale = await snapshot('payment', 'stale_')
  assert.throws(() => reconcile(retained, { ...restored, payment: stale }), /payment snapshot/)
  const missing = await snapshot('inventory', 'stale_')
  assert.throws(() => reconcile(retained, { ...restored, inventory: missing }), /inventory snapshot/)
  const partial = await snapshot('ordering', 'partial_')
  assert.throws(() => reconcile(retained, { ...restored, ordering: partial }), /ordering snapshot/)

  // Even a matching archive is insufficient if the retained facts disagree.
  for (const [owner, table] of [['payment', 'ledger'], ['inventory', 'movements'],
    ['ordering', 'inbox'], ['ordering', 'observations'], ['ordering', 'notices']]) {
    const broken = structuredClone(restored)
    broken[owner][table].pop()
    assert.throws(() => reconcile(broken, broken))
  }
  const disputed = structuredClone(restored)
  disputed.ordering.observations.find(o => o.result_type === 'StockUndone').semantic_fields.priorState = 'ABSENT'
  assert.throws(() => reconcile(disputed, disputed))
  const changed = structuredClone(restored)
  changed.inventory.reservation_lines[0].qty++
  assert.throws(() => reconcile(changed, changed))
  const flagged = structuredClone(restored)
  flagged.ordering.sagas[0].review_required = true
  assert.throws(() => reconcile(flagged, flagged))
})

test('an actual undo against the stale copy cannot prove safety after an observed hold', async () => {
  const before = await snapshot('ordering', 'partial_')
  const { order_id, undo_op } = before.sagas.find(s => s.target && !s.stock_safe)
  const command = before.outbox.find(row => row.op_id === undo_op)
  assert.equal(await deliver('inventory', 'stale_', inventory, command.envelope), 'processed')
  const stale = await snapshot('inventory', 'stale_')
  const reply = stale.outbox.find(row => row.op_id === undo_op)
  const { payload } = JSON.parse(reply.envelope)
  assert.equal(payload.effect, 'NONE')
  assert.equal(payload.priorState, 'ABSENT')
  assert.equal(await deliver('ordering', 'partial_', ordering, reply.envelope), 'quarantined')
  const after = await snapshot('ordering', 'partial_')
  const saga = after.sagas.find(s => s.order_id === order_id)
  assert.ok(saga.review_required && !saga.stock_safe)
  assert.equal(after.orders.find(o => o.id === order_id).state, 'COMPENSATING')
  assert.equal(after.quarantine[0].reason, 'missing_hold')
})

test('only matching offline copies admit a duplicate probe, without new effects', async () => {
  const retained = await stores('')
  const restored = await stores('copy_')
  assert.deepEqual(reconcile(retained, restored), { confirmed: 1, cancelled: 2 })
  const refunded = restored.ordering.sagas.find(s => s.target && s.commit_op)
  for (const [name, handler, op] of [['payment', payment, refunded.charge_op], ['inventory', inventory, refunded.reserve_op]]) {
    const original = restored.ordering.outbox.find(row => row.op_id === op)
    assert.equal(await deliver(name, 'copy_', handler, original.envelope), 'duplicate')
    const delayed = JSON.stringify({ ...JSON.parse(original.envelope), messageId: randomUUID() })
    assert.equal(await deliver(name, 'copy_', handler, delayed), 'processed')
    const after = await snapshot(name, 'copy_')
    for (const table of name === 'payment' ? ['payments', 'ledger', 'outcomes'] : ['stock', 'movements', 'reservations', 'outcomes']) {
      assert.deepEqual(after[table], restored[name][table])
    }
    assert.equal(after.outbox.length, restored[name].outbox.length + 1)
    assert.equal(after.quarantine.length, 0)
  }
  assert.deepEqual(reconcile(retained, await stores('')), { confirmed: 1, cancelled: 2 })
})
