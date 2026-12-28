import { expect, it } from 'vitest'
import { sourceLimit } from '../src/limits.js'

it('separates operations and peers, expires windows and bounds cardinality', () => {
  const limit = sourceLimit(2)
  for (let i = 0; i < 30; i++) expect(limit('a', 'POST /v1/sessions', 0)).toBe(0)
  expect(limit('a', 'POST /v1/sessions', 500)).toBe(60)
  expect(limit('a', 'POST /v1/users', 500)).toBe(0)
  expect(limit('b', 'POST /v1/sessions', 500)).toBe(0)
  expect(limit('c', 'POST /v1/sessions', 500)).toBeGreaterThan(0)
  expect(limit('c', 'POST /v1/sessions', 60_000)).toBe(0)
})
