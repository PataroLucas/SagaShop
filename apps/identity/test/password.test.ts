import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { Capacity } from '@shop/runtime'
import { hashPassword, verifyPassword, digestToken } from '../src/password.js'

it('salts each Argon2id result and checks the original password only', async () => {
  const password = randomBytes(24).toString('hex')
  const a = await hashPassword(password)
  const b = await hashPassword(password)
  expect(a.salt.equals(b.salt)).toBe(false)
  expect(a.hash.equals(b.hash)).toBe(false)
  expect(await verifyPassword(password, a)).toBe(true)
  expect(await verifyPassword(password + 'x', a)).toBe(false)
})

it('accepts only canonical 256-bit bearer tokens', () => {
  const token = randomBytes(32).toString('base64url')
  expect(digestToken('Bearer ' + token)).toHaveLength(32)
  for (const value of [token + '=', token.slice(1), token.slice(0, -1) + 'Z', '*'.repeat(43)]) {
    expect(digestToken('Bearer ' + value)).toBeNull()
  }
})

it('admits two active and four queued hashes, then releases capacity', async () => {
  const password = randomBytes(24).toString('hex')
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => hashPassword(password)))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(6)
  const overflow = results.filter(result => result.status === 'rejected')
  expect(overflow).toHaveLength(4)
  for (const result of overflow) expect(result.reason).toBeInstanceOf(Capacity)
  expect((await hashPassword(password)).hash).toHaveLength(32)
})
