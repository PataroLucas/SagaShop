import { describe, expect, it } from 'vitest'
import { compatible, stockSafe, type Fact } from '../src/evidence.js'

const held: Fact = { type: 'StockReserved', heldUntil: '2026-12-28T00:00:00Z' }
const expired: Fact = { type: 'StockExpired', expiredAt: '2026-12-28T00:00:01Z' }
const committed: Fact = { type: 'StockCommitted' }
const none: Fact = { type: 'StockUndone', effect: 'NONE' }
const released: Fact = { type: 'StockUndone', effect: 'RELEASED', priorState: 'HELD' }
const restocked: Fact = { type: 'StockUndone', effect: 'RESTOCKED', priorState: 'COMMITTED' }
const refunded: Fact = { type: 'PaymentReversed', effect: 'REFUNDED' }
const approved: Fact = { type: 'PaymentApproved' }
const cases: [Fact, Fact, boolean][] = [
  [held, expired, true], [expired, released, false], [expired, committed, false],
  [expired, { ...none, priorState: 'EXPIRED' }, true],
  [committed, restocked, true], [committed, released, false], [committed, none, false],
  [held, { ...none, priorState: 'ABSENT' }, false], [held, released, true],
  [{ type: 'StockCommitRejected', reason: 'EXPIRED' }, released, false],
  [{ type: 'StockCommitRejected', reason: 'FENCED' }, released, true],
  [{ type: 'StockCommitRejected', reason: 'FENCED' }, restocked, false],
  [{ type: 'StockRejected', reason: 'SHORTAGE' }, { ...none, priorState: 'REJECTED' }, true],
  [{ type: 'StockRejected', reason: 'SHORTAGE' }, expired, false],
  [{ type: 'StockRejected', reason: 'FENCED' }, { ...none, priorState: 'ABSENT' }, true],
  [{ type: 'StockRejected', reason: 'FENCED' }, { ...none, priorState: 'REJECTED' }, false],
  [approved, refunded, true], [approved, { ...refunded, effect: 'NONE' }, false],
  [{ type: 'PaymentDeclined' }, refunded, false],
]
describe('compatible participant evidence', () => {
  it.each(cases)('compares %j and %j in either order', (first, second, valid) => {
    expect(compatible([first, second])).toBe(valid)
    expect(compatible([second, first])).toBe(valid)
  })
  it('requires proof for a legacy NONE and rejects an unexplained fence', () => {
    expect(stockSafe([none, held])).toBe(false)
    expect(stockSafe([none, expired])).toBe(true)
    expect(stockSafe([none, { type: 'StockRejected', reason: 'SHORTAGE' }])).toBe(true)
    expect(stockSafe([{ ...none, priorState: 'EXPIRED' }])).toBe(true)
    expect(compatible([{ ...none, priorState: 'UNDONE' }])).toBe(false)
  })
})
