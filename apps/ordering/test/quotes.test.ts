import { expect, it, vi } from 'vitest'
import { minuteLimit } from '../src/limits.js'
import { priceCart } from '../src/quotes.js'

const offer = { sku: 'X', title: 'Offer', unitCents: 99999999, version: 7, currency: 'BRL' as const }
const lines = [{ sku: 'X', qty: 99 }]

it('keeps a non-round line exact even above the signed 32-bit range', () => {
  expect(priceCart(lines, [offer])).toEqual({
    currency: 'BRL', totalCents: 9899999901,
    lines: [{
      sku: 'X', title: 'Offer', qty: 99, unitCents: 99999999,
      lineCents: 9899999901, offerVersion: 7, advisory: 'UNKNOWN',
    }],
  })
})

it.each([0, 1.25, 100000001, Number.MAX_SAFE_INTEGER + 1])('rejects invalid unit price %s before arithmetic', unitCents => {
  expect(() => priceCart([{ sku: 'X', qty: 1 }], [{ ...offer, unitCents }])).toThrow('invalid_amount')
})

it('resets only expired subject windows at the minute boundary', () => {
  const time = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    const admit = minuteLimit(1)
    admit('first')
    time.mockReturnValue(59999)
    admit('second')
    expect(() => admit('first')).toThrow('rate_limited')
    time.mockReturnValue(60000)
    admit('first')
    expect(() => admit('second')).toThrow('rate_limited')
  } finally {
    time.mockRestore()
  }
})
