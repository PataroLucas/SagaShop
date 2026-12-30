import { execFileSync } from 'node:child_process'
import { Agent } from 'node:https'
import type { FastifyInstance } from 'fastify'
import { afterEach, expect, it, vi } from 'vitest'
import { Database, Failure, start } from '../src/index.js'
import { httpProblem } from '../src/failure.js'
import { Traces } from '../src/traces.js'

it('sends the remaining rate limit delay in the 429 header', () => {
  const error = new Failure('rate_limited', { retryAfter: 43 })
  expect(httpProblem(error, 'a'.repeat(32))).toMatchObject({
    status: 429, headers: { 'retry-after': '43' }, body: { code: 'rate_limited', retryable: true },
  })
})

// Keep the real probe routes and signal handler without binding ports or sending process signals.
const servers: FastifyInstance[] = []
vi.mock('fastify', async importOriginal => {
  const { default: fastify } = await importOriginal<typeof import('fastify')>()
  return { default: () => {
    const server = fastify()
    vi.spyOn(server, 'listen').mockImplementation(() => undefined)
    servers.push(server)
    return server
  } }
})
vi.mock('node:fs', () => ({ readFileSync: () => Buffer.from('a'.repeat(64)) }))
const stopMetrics = vi.fn(async () => {})
vi.mock('../src/scrape.js', () => ({ serveMetrics: async () => stopMetrics }))

const exitCode = process.exitCode
afterEach(() => {
  process.exitCode = exitCode
  servers.length = 0
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function launch() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.stubEnv('SHOP_TELEMETRY', '1')
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const destroy = vi.spyOn(Agent.prototype, 'destroy')
  const close = vi.spyOn(Database.prototype, 'close')
  const existing = new Set(process.listeners('SIGTERM'))
  await start('ordering', () => ({}))
  const handler = process.listeners('SIGTERM').find(fn => !existing.has(fn))!
  process.off('SIGTERM', handler)
  process.off('SIGINT', handler)
  write.mockClear()
  const logs = () => write.mock.calls.map(([line]) => JSON.parse(String(line)))
  return { stop: () => handler('SIGTERM'), logs, destroy, close, probes: servers[1]! }
}

it('rejects a successful probe that finishes during drain and logs a single clean stop', async () => {
  const { stop, logs, probes, destroy, close } = await launch()
  const entered = Promise.withResolvers<void>()
  const query = Promise.withResolvers<{ rowCount: number }>()
  vi.spyOn(Database.prototype, 'run').mockImplementation(() => {
    entered.resolve()
    return query.promise
  })
  const response = probes.inject('/ready').then(reply => reply.statusCode)
  await entered.promise
  const stopping = stop()
  stop()
  query.resolve({ rowCount: 1 })
  expect(await response).toBe(503)
  await stopping
  expect(vi.getTimerCount()).toBe(0)
  expect(destroy).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(logs()).toEqual([expect.objectContaining({
    service: 'ordering', operation: 'shutdown', outcome: 'stopped', level: 'info',
  })])
})

it('drains in-flight keep-alive requests on both listeners and exits cleanly on SIGTERM', () => {
  // Run the built service in its own process so the signal, sockets and exit are real.
  const input = `
    import assert from 'node:assert/strict'
    import { execFileSync } from 'node:child_process'
    import { once } from 'node:events'
    import fs from 'node:fs'
    import http from 'node:http'
    import https from 'node:https'
    import { syncBuiltinESMExports } from 'node:module'
    import { Server } from 'node:net'
    import { setImmediate } from 'node:timers/promises'
    import { start } from './dist/index.js'

    const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
      '-nodes', '-subj', '/CN=proxy', '-addext', 'subjectAltName=DNS:proxy', '-keyout', '-', '-out', '-'],
      { stdio: 'pipe' })
    const read = fs.readFileSync
    fs.readFileSync = (path, ...args) => {
      if (!String(path).startsWith('/run/shop/')) return read(path, ...args)
      return path === '/run/shop/db' ? Buffer.from('a'.repeat(64)) : pem
    }
    syncBuiltinESMExports()
    const listeners = []
    const listen = Server.prototype.listen
    Server.prototype.listen = function () {
      listeners.push(this)
      return listen.call(this, 0, '127.0.0.1')
    }
    await start('ordering', db => {
      let pending = 0
      db.run = async () => {
        const signal = once(process, 'SIGTERM')
        if (++pending === 2) process.kill(process.pid, 'SIGTERM')
        await signal
        await setImmediate() // Let both servers start closing before the queries finish.
        return { rowCount: 1 }
      }
      const close = db.close.bind(db)
      db.close = async () => {
        await close()
        console.log(JSON.stringify({ operation: 'db.close' }))
      }
      return {}
    })
    assert.equal(listeners.length, 2)
    await Promise.all(listeners.map(async server => {
      const client = server instanceof https.Server ? https : http
      const agent = new client.Agent({ keepAlive: true, ca: pem, cert: pem, key: pem, servername: 'proxy' })
      async function request(path) {
        const req = client.get({ agent, host: '127.0.0.1', port: server.address().port, path })
        const [res] = await once(req, 'response')
        res.resume()
        await once(res, 'end')
        return [req.reusedSocket, res.statusCode, res.headers.connection]
      }
      assert.deepEqual(await request('/live'), [false, 200, 'keep-alive'])
      assert.deepEqual(await request('/ready'), [true, 503, 'close'])
      assert.equal(server.keepAliveTimeout, 5000)
    }))
  `
  const output = execFileSync(process.execPath, ['--input-type=module'], {
    input, cwd: new URL('../', import.meta.url), env: { ...process.env, SHOP_TELEMETRY: '0' },
    encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
  })
  const logs = output.trim().split('\n').map(line => JSON.parse(line))
  expect(logs.filter(log => ['db.close', 'shutdown'].includes(log.operation))).toEqual([
    { operation: 'db.close' }, expect.objectContaining({ operation: 'shutdown', outcome: 'stopped' }),
  ])
}, 10000)

it('requires certificate verification and TLS 1.2 or higher on the peer agent', async () => {
  const { stop, destroy } = await launch()
  await stop()
  expect(destroy.mock.contexts[0]).toMatchObject({ options: { minVersion: 'TLSv1.2', rejectUnauthorized: true } })
})

it('still closes peers, traces and the database after a close error without logging its contents', async () => {
  const { stop, logs, destroy, close } = await launch()
  const error = Error('secret-canary')
  stopMetrics.mockRejectedValueOnce(error)
  const traces = vi.spyOn(Traces.prototype, 'close').mockRejectedValueOnce(error)
  await stop()
  expect(destroy).toHaveBeenCalledTimes(1)
  expect(traces).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledTimes(1)
  expect(process.exitCode).toBe(1)
  expect(logs()).toEqual([expect.objectContaining({
    service: 'ordering', operation: 'shutdown', outcome: 'failed', level: 'error',
  })])
  expect(JSON.stringify(logs())).not.toContain(error.message)
})

it('reports failure and forces exit after 15 seconds if cleanup stalls', async () => {
  const { stop, logs, close } = await launch()
  const entered = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<void>()
  close.mockImplementationOnce(() => {
    entered.resolve()
    return pending.promise
  })
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw Error('forced exit') })
  const timers = vi.spyOn(globalThis, 'setTimeout')
  const stopping = stop()
  await entered.promise
  // A pending promise alone cannot keep Node alive after the servers close.
  const deadline = timers.mock.results[0]!
  expect(deadline.type === 'return' && deadline.value.hasRef()).toBe(true)
  vi.advanceTimersByTime(14999)
  expect(exit).not.toHaveBeenCalled()
  expect(() => vi.advanceTimersByTime(1)).toThrow('forced exit')
  expect(exit).toHaveBeenCalledWith(1)
  pending.resolve()
  await stopping
  expect(logs()).toEqual([expect.objectContaining({ operation: 'shutdown', outcome: 'failed', level: 'error' })])
})
