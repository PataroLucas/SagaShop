import { Client, Pool } from 'pg'
import { afterEach, expect, it, vi } from 'vitest'
import { Database } from '../src/database.js'
import { Failure, httpProblem } from '../src/failure.js'
import { retryDelivery } from '../src/retry.js'

const traceId = 'a'.repeat(32)

function database() {
  return new Database('inventory', Buffer.alloc(0), '', vi.fn())
}

function immediateCheckout() {
  return vi.spyOn(Pool.prototype, 'connect').mockImplementation(callback => {
    const client = Object.assign(new Client(), { release: vi.fn() })
    callback(undefined, client, client.release)
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('discards an uncertain commit without advertising or attempting a retry', async () => {
  const db = database()
  const lost = Object.assign(Error('lost commit reply'), { code: 'ECONNRESET' })
  const client = Object.assign(new Client(), {
    release: vi.fn(),
    query: vi.fn(async (sql: string) => {
      if (sql === 'COMMIT') throw lost
    }),
  })
  vi.spyOn(Pool.prototype, 'connect').mockImplementation(callback => callback(undefined, client, client.release))

  const error: unknown = await retryDelivery(() => db.transaction(async () => 1, 'handler')).catch(e => e)
  expect(client.query.mock.calls).toEqual([['BEGIN'], ['COMMIT']])
  expect(client.release.mock.calls).toEqual([[true]])
  await db.close()
  expect(error).toMatchObject({ code: 'unexpected', cause: lost })
  const response = httpProblem(error, traceId)
  expect(response).toMatchObject({ status: 500, body: { code: 'unexpected', retryable: false, traceId } })
  expect(response.headers).not.toHaveProperty('retry-after')
  expect(JSON.stringify(response)).not.toContain(lost.message)
})

it('keeps malformed peer replies and temporary capacity failures distinct', () => {
  expect(httpProblem(new Failure('unexpected'), traceId).status).toBe(502)
  expect(httpProblem(new Failure('retry_later'), traceId)).toMatchObject({
    status: 503, body: { retryable: true }, headers: { 'retry-after': '1' },
  })
})

it.each(['success', 'failure'])('holds a timed-out lookup permit until late checkout %s', async outcome => {
  vi.useFakeTimers()
  const db = database()
  const connect = immediateCheckout()
  const hold = Promise.withResolvers<void>()
  const first = db.run('lookup', () => hold.promise)
  await vi.advanceTimersByTimeAsync(0)

  // The queue consumed 150 ms of the caller's 200 ms budget before checkout.
  let finish!: Parameters<Pool['connect']>[0]
  connect.mockImplementationOnce(cb => { finish = cb })
  const work = vi.fn(async () => true)
  const expired = expect(db.run('lookup', work)).rejects.toMatchObject({ code: 'retry_later' })
  await vi.advanceTimersByTimeAsync(150)
  hold.resolve()
  await first
  await vi.advanceTimersByTimeAsync(50)
  await expired

  const order: string[] = []
  const cancelling = Promise.withResolvers<void>()
  const lookup = db.run('lookup', async () => { order.push('lookup') })
  const cancel = db.run('cancel', async () => {
    order.push('cancel')
    await cancelling.promise
  })
  await db.run('probe', async () => { order.push('probe') })
  expect(order).toEqual(['probe'])
  expect(connect).toHaveBeenCalledTimes(3)

  const late = Object.assign(new Client(), { release: vi.fn(() => { order.push('release') }) })
  if (outcome === 'success') finish(undefined, late, late.release)
  else finish(Error('connection failed'), undefined, vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  expect(order).toEqual(outcome === 'success' ? ['probe', 'release', 'cancel'] : ['probe', 'cancel'])
  cancelling.resolve()
  await Promise.all([cancel, lookup])
  expect(work).not.toHaveBeenCalled()
  expect(order.at(-1)).toBe('lookup')
  await db.close()
})

it('returns the permit after a checkout failure within the budget', async () => {
  const db = database()
  immediateCheckout().mockImplementationOnce(cb => cb(Error('connection failed'), undefined, vi.fn()))
  await expect(db.run('lookup', async () => 1)).rejects.toMatchObject({ code: 'retry_later' })
  expect(await db.run('lookup', async () => 2)).toBe(2)
  await db.close()
})

it('expires a queued lookup without starting a checkout or freeing the active permit', async () => {
  vi.useFakeTimers()
  const db = database()
  const connect = immediateCheckout()
  const hold = Promise.withResolvers<void>()
  const first = db.run('lookup', () => hold.promise)
  const expired = expect(db.run('lookup', async () => 1)).rejects.toMatchObject({ code: 'retry_later' })
  await vi.advanceTimersByTimeAsync(200)
  await expired
  const next = db.run('lookup', async () => 2)
  await vi.advanceTimersByTimeAsync(0)
  expect(connect).toHaveBeenCalledTimes(1)
  hold.resolve()
  await first
  expect(await next).toBe(2)
  await db.close()
})

it('reserves the probe slot while a timed-out connection is still closing in pg-pool', async () => {
  vi.useFakeTimers()
  const db = database()
  // Keep Pool.connect, its idle queue and both driver timers. Only replace the socket handshake.
  const handshake = vi.spyOn(Client.prototype, 'connect').mockImplementation(function (this: Client, callback) {
    Reflect.apply(callback, this, [null, this])
  })
  const hold = Promise.withResolvers<void>()
  const slots = ['http', 'handler', 'handler', 'relay', 'timer'] as const
  const busy = slots.map(slot => db.run(slot, () => hold.promise))
  await db.run('probe', async () => true)

  // The HTTP request and lookup arrive together with just one idle client.
  let finish!: () => void
  handshake.mockImplementationOnce(callback => {
    finish = () => Reflect.apply(callback, undefined, [Error('connection closed')])
  })
  busy.push(db.run('http', () => hold.promise))
  const expired = expect(db.run('lookup', async () => true)).rejects.toMatchObject({ code: 'retry_later' })
  await vi.advanceTimersByTimeAsync(100)
  const order: string[] = []
  const next = db.run('lookup', async () => { order.push('lookup'); await hold.promise })
  await vi.advanceTimersByTimeAsync(100)
  await expired
  const probe = db.run('probe', async () => { order.push('probe') })
  await vi.advanceTimersByTimeAsync(0)
  order.push('close')
  finish()
  hold.resolve()
  await Promise.all([...busy, probe, next])
  await db.close()
  expect(order).toEqual(['probe', 'close', 'lookup'])
})
