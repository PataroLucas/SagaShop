import type { MessageType } from '@shop/contracts'

export type Fact = {
  type: MessageType
  effect?: string
  reason?: string
  priorState?: string
  heldUntil?: string
  expiredAt?: string
}

// Each fact restricts the possible state immediately before an undo. Intersection
// makes comparison symmetric, including when the undo arrives before its cause.
const possible = ['HELD', 'COMMITTED', 'EXPIRED', 'REJECTED', 'ABSENT']
function permits(fact: Fact, state: string) {
  switch (fact.type) {
    case 'StockReserved': return ['HELD', 'COMMITTED', 'EXPIRED'].includes(state)
    case 'StockRejected': return state === (fact.reason === 'SHORTAGE' ? 'REJECTED' : 'ABSENT')
    case 'StockExpired': return state === 'EXPIRED'
    case 'StockCommitted': return state === 'COMMITTED'
    case 'StockCommitRejected':
      if (fact.reason === 'EXPIRED') return state === 'EXPIRED'
      return fact.reason === 'FENCED' && (state === 'HELD' || state === 'EXPIRED')
    case 'StockUndone':
      if (fact.priorState && fact.priorState !== state) return false
      if (fact.effect === 'RELEASED') return state === 'HELD'
      if (fact.effect === 'RESTOCKED') return state === 'COMMITTED'
      return ['EXPIRED', 'REJECTED', 'ABSENT'].includes(state)
    default: return true
  }
}

export function compatible(facts: Fact[]) {
  const reversal = facts.find(f => f.type === 'PaymentReversed')
  if (reversal && facts.some(f => f.type === 'PaymentApproved' && reversal.effect !== 'REFUNDED' ||
    f.type === 'PaymentDeclined' && reversal.effect !== 'NONE')) return false
  return possible.some(state => facts.every(f => permits(f, state)))
}

// An ambiguous legacy fence counts as received, but cannot finish compensation.
export function stockSafe(facts: Fact[]) {
  const undo = facts.find(f => f.type === 'StockUndone')
  if (!undo || !compatible(facts)) return false
  if (undo.priorState || undo.effect !== 'NONE') return true
  return facts.some(f => f.type === 'StockExpired' || f.type === 'StockRejected' ||
    f.type === 'StockCommitRejected' && f.reason === 'EXPIRED')
}
