import { createHash, randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { decode, routes } from '../src/messages.js'

const digest = createHash('sha256').update('[["A",1]]').digest('hex')
const line = { lineDigest: digest }
const money = { amountCents: 1, currency: 'BRL' }
const reserve = { ...line, reserveOpId: randomUUID() }
const now = '2026-12-27T13:00:00Z'
const orderId = randomUUID()
const opId = randomUUID()
const samples = {
  ReserveStock: { ...line, lines: [{ sku: 'A', qty: 1 }] },
  StockReserved: { ...line, heldUntil: now },
  StockRejected: { ...line, reason: 'SHORTAGE' },
  StockExpired: { ...line, expiredAt: now },
  CommitStock: reserve, StockCommitted: reserve,
  StockCommitRejected: { ...line, reason: 'EXPIRED' },
  UndoStock: line, StockUndone: { ...line, effect: 'NONE' },
  AuthorizePayment: money, PaymentApproved: { ...money, decisionId: randomUUID() },
  PaymentDeclined: { ...money, reason: 'DECLINED' },
  ReversePayment: money, PaymentReversed: { ...money, effect: 'REFUNDED' },
} satisfies Record<keyof typeof routes, object>

function delivery(type: keyof typeof routes, payload: unknown, extra = {}) {
  const [producer, queue] = routes[type]
  const body = Buffer.from(JSON.stringify({
    messageId: randomUUID(), type, schemaVersion: 1, producer, orderId, opId,
    correlationId: orderId, causationId: randomUUID(), occurredAt: now, payload, ...extra,
  }))
  return { body, exchange: producer + '.out', routingKey: type + '.v1', queue }
}

for (const type of Object.keys(samples) as (keyof typeof samples)[]) {
  it(type + ' accepts the fixture and rejects incomplete or misrouted deliveries', () => {
    const valid = delivery(type, samples[type])
    expect(decode(valid)?.type).toBe(type)
    expect(decode(delivery(type, {}))).toBeNull()
    expect(decode({ ...valid, exchange: '' })).toBeNull()
    expect(decode({ ...valid, routingKey: type + '.v2' })).toBeNull()
    expect(decode({ ...valid, queue: 'wrong.in' })).toBeNull()
    expect(decode(delivery(type, samples[type], { schemaVersion: 2 }))).toBeNull()
  })
}
it('preserves legacy omission and accepts the six valid stock undo pairs', () => {
  expect(decode(delivery('StockUndone', samples.StockUndone))?.payload).not.toHaveProperty('priorState')
  for (const [priorState, effect] of Object.entries({
    HELD: 'RELEASED', COMMITTED: 'RESTOCKED', EXPIRED: 'NONE',
    ABSENT: 'NONE', REJECTED: 'NONE', UNDONE: 'NONE',
  })) {
    const pair = { ...line, priorState, effect }
    expect(decode(delivery('StockUndone', pair))?.payload).toEqual(pair)
    expect(decode(delivery('StockUndone', { ...pair, effect: effect === 'NONE' ? 'RELEASED' : 'NONE' }))).toBeNull()
  }
})
it('rejects bad digests, invalid JSON, oversized, uncorrelated and malformed envelopes', () => {
  const good = delivery('ReserveStock', samples.ReserveStock)
  for (const body of [Buffer.alloc(32769, 65), Buffer.from('{'), Buffer.from([255])]) {
    expect(decode({ ...good, body })).toBeNull()
  }
  for (const extra of [{ correlationId: randomUUID() }, { occurredAt: '2026-02-30T01:02:03Z' },
    { producer: 'payment' }, { orderId: 'unsafe' }]) {
    expect(decode(delivery('ReserveStock', samples.ReserveStock, extra))).toBeNull()
  }
  expect(decode(delivery('ReserveStock', { ...line, lines: [{ sku: 'A', qty: 2 }] }))).toBeNull()
})
it('ignores additive fields in decoded output and rejects unsafe monetary values', () => {
  const msg = delivery('AuthorizePayment', { ...money, extension: 'not-logged' }, { future: true })
  expect(decode(msg)?.payload).toEqual(money)
  for (const amountCents of [-1, 0, 0.5, 198000000001]) {
    expect(decode(delivery('AuthorizePayment', { ...money, amountCents }))).toBeNull()
  }
})

it('does not round fractional wire amounts into whole centavos', () => {
  const msg = delivery('AuthorizePayment', money)
  const body = Buffer.from(msg.body.toString().replace('"amountCents":1', '"amountCents":1.00000000000000001'))
  expect(decode({ ...msg, body })).toBeNull()
})
