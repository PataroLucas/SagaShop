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

it('keeps authenticated reads outside the public budget but inside the shared IP cap', () => {
  const limit = sourceLimit(1)
  for (let i = 0; i < 120; i++) expect(limit('a', 'GET /v1/products', 0)).toBe(0)
  expect(limit('a', 'GET /v1/categories', 0)).toBe(60)
  expect(limit('a', 'GET /v1/sessions/current', 0)).toBe(0)
  expect(limit('a', 'GET /v1/admin/products/{sku}', 0)).toBe(0)
  for (let i = 123; i < 300; i++) expect(limit('a', 'GET /v1/orders', 0)).toBe(0)
  expect(limit('a', 'GET /v1/sessions/current', 0)).toBe(60)
  expect(limit('a', undefined, 0)).toBe(60)
  expect(limit('a', 'GET /v1/products', 60_000)).toBe(0)
})

it('admits the mixed public and authenticated read workload from one IP', () => {
  const limit = sourceLimit(1)
  for (let i = 0; i < 56; i++) expect(limit('a', 'GET /v1/orders', 0)).toBe(0)
  for (let i = 0; i < 94; i++) expect(limit('a', 'GET /v1/products', 0)).toBe(0)
})
