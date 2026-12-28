import { expect, it } from 'vitest'
import { permits } from '../src/permits.js'

it('limits active work and queue size, releases after failure and expires waiters', async () => {
  const run = permits(2, 1)
  const hold = Promise.withResolvers<void>()
  const active = [run(() => hold.promise, 50), run(() => hold.promise, 50)]
  const queued = run(async () => 1, 10)
  await expect(run(async () => 2, 10)).rejects.toThrow('capacity')
  await expect(queued).rejects.toThrow('capacity')
  const next = run(async () => 3, 100)
  hold.resolve()
  await Promise.all(active)
  expect(await next).toBe(3)
  await expect(run(async () => { throw Error('failed') }, 50)).rejects.toThrow('failed')
  expect(await run(async () => 4, 50)).toBe(4)
})
