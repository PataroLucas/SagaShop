import { expect, it } from 'vitest'
import { Failure } from '../src/failure.js'
import { Reconnect, retryDelivery, RolledBack } from '../src/retry.js'

it('releases a transaction before retrying a known rollback and caps failed attempts', async () => {
  let count = 0
  const run = () => {
    count++
    return count === 2 ? Promise.resolve('ok') : Promise.reject(new RolledBack())
  }
  expect(await retryDelivery(run)).toBe('ok')
  await expect(retryDelivery(run)).rejects.toBeInstanceOf(RolledBack)
  expect(count).toBe(5)
})

it('leaves connection loss and unknown commits to redelivery', async () => {
  let count = 0
  const ambiguous = new Failure('retry_later', { cause: Error('lost commit') })
  await expect(retryDelivery(async () => { count++; throw ambiguous })).rejects.toBe(ambiguous)
  expect(count).toBe(1)
})

it('caps jitter, backs off on consecutive faults and resets after progress', () => {
  const retry = new Reconnect()
  expect(retry.next(0.5)).toBe(250)
  expect(retry.next(0.5)).toBe(500)
  for (let i = 0; i < 15; i++) expect(retry.next(1)).toBeLessThanOrEqual(30000)
  retry.reset()
  expect(retry.next(0.5)).toBe(250)
  expect(retry.next(0)).toBeLessThan(500)
})
