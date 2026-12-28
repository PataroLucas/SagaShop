import { afterEach, expect, it, vi } from 'vitest'
import { health } from '../src/health.js'
import { Admission } from '../src/admission.js'

const opened: ReturnType<typeof health>[] = []
const logs: string[] = []
function app(db = async () => true, broker = () => false) {
  const instance = health(db, broker, line => logs.push(line))
  opened.push(instance)
  return instance
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map(instance => instance.server.close()))
  logs.length = 0
})

it('keeps HTTP ready during broker outage, then recovers without restarting', async () => {
  let connected = false
  const { server, drain } = app(undefined, () => connected)
  expect((await server.inject('/live')).statusCode).toBe(200)
  expect((await server.inject('/ready')).json()).toEqual({ ready: true, broker: 'degraded' })
  expect((await server.inject('/workers/ready')).statusCode).toBe(503)
  connected = true
  expect((await server.inject('/workers/ready')).statusCode).toBe(200)
  drain()
  expect((await server.inject('/ready')).statusCode).toBe(503)
  expect((await server.inject('/workers/ready')).statusCode).toBe(503)
})
it('keeps failure details and untrusted fields out of logs and responses', async () => {
  const db = vi.fn(async () => { throw Error('secret-canary') })
  const { server } = app(db, () => true)
  expect((await server.inject('/live')).statusCode).toBe(200)
  expect(db).not.toHaveBeenCalled()
  for (const url of ['/ready', '/workers/ready', '/secret-canary']) {
    const response = await server.inject({ url: url + '?secret-canary', headers: {
      authorization: 'secret-canary', 'x-request-id': 'secret-canary',
    } })
    expect(response.statusCode).toBe(url === '/secret-canary' ? 404 : 503)
    expect(response.body).not.toContain('secret-canary')
  }
  expect(logs.join('')).not.toContain('secret-canary')
  expect(JSON.parse(logs[0]!)).toMatchObject({ service: 'ordering', requestId: expect.any(String) })
})
it('reserves a probe permit under contention and releases on errors', async () => {
  const admission = new Admission()
  let finish!: () => void
  const work = new Promise<void>(resolve => { finish = resolve })
  const held = (['http', 'http', 'lookup', 'handler', 'handler', 'timer', 'relay'] as const)
    .map(group => admission.run(group, async () => work))
  expect(await admission.run('probe', async () => true)).toBe(true)
  await expect(admission.run('handler', async () => false, 10)).rejects.toThrow('capacity')
  finish()
  await Promise.all(held)
  await expect(admission.run('probe', async () => { throw Error('failed') })).rejects.toThrow('failed')
  expect(await admission.run('probe', async () => true)).toBe(true)
})
it('shares one fair slot between cancellations and authenticated lookups', async () => {
  const permits = new Admission()
  const seen: string[] = []
  await Promise.all((['lookup', 'lookup', 'cancel', 'cancel'] as const).map(group =>
    permits.run(group, async () => { seen.push(group) })))
  expect(seen).toEqual(['lookup', 'cancel', 'lookup', 'cancel'])
})

it('admits a cancellation after a burst of 16 lookups and drains the accepted lookups in order', async () => {
  const admission = new Admission()
  const hold = Promise.withResolvers<void>()
  const busy = admission.run('lookup', () => hold.promise)
  const seen: (number | string)[] = []
  const lookups = Array.from({ length: 15 }, (_, i) =>
    admission.run('lookup', async () => { seen.push(i) }))
  const overflow = expect(admission.run('lookup', async () => false)).rejects.toThrow('capacity')
  const cancel = admission.run('cancel', async () => { seen.push('cancel') })
  const full = expect(admission.run('cancel', async () => false)).rejects.toThrow('capacity')

  hold.resolve()
  await Promise.all([busy, ...lookups, overflow, cancel, full])
  expect(seen).toEqual(['cancel', ...lookups.keys()])
})

it('uses all 16 places in a mixed queue and lets a lookup run between cancellations', async () => {
  const admission = new Admission()
  const hold = Promise.withResolvers<void>()
  const busy = admission.run('lookup', () => hold.promise)
  const seen: (number | string)[] = []
  const cancellations = Array.from({ length: 15 }, (_, i) =>
    admission.run('cancel', async () => { seen.push(i) }))
  const lookup = admission.run('lookup', async () => { seen.push('lookup') })

  hold.resolve()
  await Promise.all([busy, ...cancellations, lookup])
  expect(seen.slice(0, 3)).toEqual([0, 'lookup', 1])
  expect(seen).toHaveLength(16)
})

it('keeps the last place available for another cancellation after a timeout', async () => {
  vi.useFakeTimers()
  try {
    const admission = new Admission()
    const hold = Promise.withResolvers<void>()
    const busy = admission.run('lookup', () => hold.promise)
    const waiting = Array.from({ length: 15 }, () => admission.run('lookup', async () => true))
    const expired = expect(admission.run('cancel', async () => false, 10)).rejects.toThrow('capacity')
    await vi.advanceTimersByTimeAsync(10)
    await expired

    const overflow = expect(admission.run('lookup', async () => false)).rejects.toThrow('capacity')
    const replacement = admission.run('cancel', async () => true)
    hold.resolve()
    await Promise.all([busy, ...waiting, overflow, replacement])
  } finally {
    vi.useRealTimers()
  }
})

it('fails an outstanding readiness request if shutdown starts during the DB check', async () => {
  const entered = Promise.withResolvers<void>()
  const result = Promise.withResolvers<boolean>()
  const { server, drain } = app(() => {
    entered.resolve()
    return result.promise
  }, () => true)
  const response = server.inject('/workers/ready').then(reply => reply.statusCode)
  await entered.promise
  drain()
  result.resolve(true)
  expect(await response).toBe(503)
})

it('bounds the probe queue and frees each slot after saturation', async () => {
  const admission = new Admission()
  const hold = Promise.withResolvers<void>()
  const busy = admission.run('probe', () => hold.promise)
  const waiting = Array.from({ length: 16 }, () => admission.run('probe', async () => true))
  await expect(admission.run('probe', async () => false)).rejects.toThrow('capacity')
  hold.resolve()
  await busy
  expect(await Promise.all(waiting)).toEqual(Array(16).fill(true))
})
