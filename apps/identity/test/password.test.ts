import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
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
