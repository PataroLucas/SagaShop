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
