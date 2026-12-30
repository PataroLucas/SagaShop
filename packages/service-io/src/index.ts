import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { TLSSocket } from 'node:tls'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import {
  decodeRequest, httpContracts, parseParent, problem, requestError, validResponse,
  type CheckedRequest, type HttpOperation, type HttpResponse,
} from '@shop/contracts'
import { workers, type Jobs } from './workers.js'
import { Metrics } from './metrics.js'
import { serveMetrics } from './scrape.js'
import { collector } from './collector.js'
import { Traces, type Span } from './traces.js'
import { Database } from './database.js'
import { Failure, httpProblem } from './failure.js'
import { httpTrace, peers, type ReadPeer } from './peer.js'

export type { Consumer } from './workers.js'
export { receive, Conflict } from './receive.js'
export { activeSpan } from './traces.js'
export { enqueue } from './outbox.js'
export { Failure, Database, type ReadPeer }
export type { Connection } from './database.js'

export function json(status: number, body: unknown) {
  return { status, body, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }
}

interface Context {
  input: CheckedRequest
  subject: string
  traceId: string
  key: string
}
type Action = (request: Context) => Promise<HttpResponse>
type Routes = Partial<Record<HttpOperation, Action>>
export type Setup = (db: Database, read: ReadPeer) => Routes
type Session = { subject: string, permissions: string[], absoluteExpiresAt: string }

declare module 'fastify' {
  interface FastifyContextConfig { operation?: HttpOperation, probe?: boolean }
  interface FastifyRequest { caller: string | null, traceId: string }
}

function callers(operation: HttpOperation): readonly string[] {
  const { access } = httpContracts[operation]
  return typeof access === 'string' ? ['proxy'] : access
}

function caller(req: FastifyRequest, allowed: readonly string[]) {
  const socket = req.raw.socket
  if (!(socket instanceof TLSSocket) || !socket.authorized) return
  const cert = socket.getPeerX509Certificate()
  return allowed.find(host => cert?.checkHost(host, { subject: 'never', wildcards: false }) === host)
}

function send(reply: FastifyReply, result: HttpResponse) {
  return reply.code(result.status).headers(result.headers ?? {}).send(result.body)
}

function checkHeaders(req: FastifyRequest) {
  const { operation, probe } = req.routeOptions.config ?? {}
  const headers = req.raw.headersDistinct
  if (headers.host?.length !== 1 || headers.cookie ||
      ['authorization', 'content-type', 'idempotency-key'].some(name => (headers[name]?.length ?? 0) > 1) ||
      !req.url.startsWith('/') || req.url.includes('#') || req.url.length > 4096) {
    throw new Failure('invalid_request')
  }
  if (headers['content-encoding']) throw new Failure('unsupported_media')
  if (!operation && !probe) throw new Failure('not_found')
  const spec = operation && httpContracts[operation]
  if (!spec?.body && (headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0)) {
    throw new Failure('invalid_request')
  }
  if (spec && typeof spec.access === 'string' && spec.access !== 'public' &&
      !/^Bearer [A-Za-z0-9._~+/-]+=*$/i.test(req.headers.authorization ?? '')) {
    throw new Failure('unauthorized')
  }
  if (spec?.body && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    throw new Failure('unsupported_media')
  }
}

export async function start(service: 'ordering' | 'inventory' | 'payment', setup: Setup, migration = 2, jobs?: Jobs) {
  const log = (operation: string, outcome: string) => {
    const level = outcome === 'failed' ? 'error' : operation === 'database' ? 'warn' : 'info'
    process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, service, operation, outcome }) + '\n')
  }
  const file = (name: string) => readFileSync('/run/shop/' + name)
  const tls = { ca: file('ca.crt'), cert: file('server.crt'), key: file('server.key') }
  const password = file('db').toString().trim()
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid database credential')
  const traces = process.env.SHOP_TELEMETRY === '1' ? new Traces(service, collector(tls)) : undefined
  const db = new Database(service, tls.ca, password, () => log('database', 'connection_error'), traces && new Metrics())
  const peer = peers(service, tls)
  const routes = setup(db, peer.read)
  const operations = Object.keys(routes) as HttpOperation[]
  const allowed = [...new Set(['proxy', ...operations.flatMap(callers)])]
  const serverOptions = {
    connectionTimeout: 2000, keepAliveTimeout: 5000, exposeHeadRoutes: false, forceCloseConnections: 'idle',
  } as const
  const app = Fastify({
    ...serverOptions,
    frameworkErrors(_error, req, reply) {
      // The router can reject a malformed URL before onRequest runs.
      const result = problem(caller(req, allowed) ? 'invalid_request' : 'forbidden', req.id)
      send(reply, result)
    },
    https: { ...tls, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    logger: false, requestIdHeader: false, genReqId: () => randomUUID().replaceAll('-', ''),
    requestTimeout: 2000, bodyLimit: 32768,
  })
  app.decorateRequest('caller', null)
  app.decorateRequest('traceId', '')
  // Only the joint lab has an edge proxy that resets public trace headers.
  const trustProxy = process.env.SHOP_TRUST_PROXY_TRACE === '1'
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_, body, done) => done(null, body))
  const requiredVersion = traces ? { ordering: 7, inventory: 6, payment: 5 }[service] : migration
  const exporter = traces && setInterval(() => { void traces.flush() }, 200).unref()
  const spans = new WeakMap<object, Span>()
  let active = 0
  const release = () => { active-- }
  app.addHook('onRequest', (req, reply, done) => {
    reply.header('cache-control', 'no-store')
    const { operation, probe } = req.routeOptions.config ?? {}
    req.caller = caller(req, operation ? callers(operation) : probe ? ['proxy'] : allowed) ?? null
    req.traceId = req.id
    if (!req.caller) return done(new Failure('forbidden'))
    const parents = req.raw.headersDistinct.traceparent
    const trusted = req.caller === 'ordering' || (req.caller === 'proxy' && trustProxy)
    const parent = operation && trusted && parents?.length === 1 ? parents[0] : undefined
    if (!traces) {
      req.traceId = parseParent(parent)?.traceId ?? req.id
      return httpTrace.run(req.traceId, done)
    }
    const route = req.routeOptions.url
    const span = traces.start(route ? req.method + ' ' + route : 'unknown', 'server', parent)
    req.traceId = span.traceId
    spans.set(req, span)
    span.run(done)
  })
  app.addHook('onRequest', async (req, reply) => {
    checkHeaders(req)
    if (req.routeOptions.config.probe) return
    if (active >= 32) throw new Failure('retry_later')
    active++
    // A parse error or disconnect may prevent the handler from taking ownership.
    reply.raw.once('close', release)
  })
  app.addHook('onResponse', async (req, reply) => {
    const span = spans.get(req)
    const outcome = reply.statusCode
    span?.end(outcome, outcome >= 400)
    db.metrics?.http(req.method, req.routeOptions.url ?? 'unknown', outcome, reply.elapsedTime)
    process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level: outcome >= 500 ? 'error' : 'info',
      service, operation: req.routeOptions.url ?? 'unknown', outcome, durationMs: reply.elapsedTime,
      requestId: req.id, traceId: req.traceId }) + '\n')
  })
  app.setErrorHandler((error, req, reply) => send(reply, httpProblem(error, req.traceId)))

  let draining = false
  async function readiness() {
    if (draining) throw new Failure('retry_later')
    const ready = await db.run('probe', async client => client.query(
      'SELECT 1 FROM foundation.migrations WHERE version = $2 AND current_user = $1 AND current_database() = $1',
      [service, requiredVersion]))
    if (draining || ready.rowCount !== 1) throw new Failure('retry_later')
    return { ready: true }
  }
  if (jobs) await readiness()
  const stopMetrics = traces && await serveMetrics(service, db, traces, tls)
  const background = jobs && workers(db, service, jobs, traces)
  const probes = Fastify(serverOptions)
  // A request still in flight when close() reaps idle sockets must not start another keep-alive wait.
  async function closeOnDrain(_req: FastifyRequest, reply: FastifyReply, payload: unknown) {
    if (draining) reply.header('connection', 'close')
    return payload
  }
  app.addHook('onSend', closeOnDrain)
  probes.addHook('onSend', closeOnDrain)
  probes.setErrorHandler((_error, _req, reply) => reply.code(503).send())
  const checks = {
    '/live': async () => ({ live: true }),
    '/ready': readiness,
    '/workers/ready': async () => {
      if (!background?.ready()) throw new Failure('retry_later')
      return readiness()
    },
  }
  for (const [path, check] of Object.entries(checks)) {
    probes.get(path, check)
    app.get(path, { config: { probe: true } }, check)
  }

  for (const operation of operations) {
    const [method, path] = operation.split(' ')
    const { access } = httpContracts[operation]
    const isPublic = typeof access === 'string'
    app.route<{ Params: Record<string, string>, Querystring: Record<string, string>, Body: Buffer }>({
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
      url: path!.replace('{sku}', ':sku').replace('{id}', ':id'),
      config: { operation },
      async handler(req, reply) {
        if (reply.raw.destroyed) return
        reply.raw.off('close', release)
        try {
          const headers: Record<string, string> = {}
          for (const field of ['authorization', 'content-type', 'idempotency-key']) {
            const value = req.raw.headersDistinct[field]?.[0]
            if (value !== undefined) headers[field] = value
          }
          const authorization = headers.authorization
          const input = decodeRequest(operation, {
            params: req.params, query: req.query, headers, ...(req.body === undefined ? {} : { body: req.body }),
          }, req.caller!)
          if (!input) throw new Failure(requestError(operation, req.body))
          // UUID path parameters and PostgreSQL results must agree for response
          // validation and keyed retries, including mixed-case input.
          if (input.params.id) input.params.id = input.params.id.toLowerCase()
          let subject = ''
          if (isPublic && authorization) {
            const session = await peer.read('POST /internal/v1/introspect', { headers: { authorization } }) as Session
            if (Date.parse(session.absoluteExpiresAt) <= Date.now()) throw new Failure('unauthorized')
            if (access !== 'self' && !session.permissions.includes(access)) throw new Failure('forbidden')
            subject = session.subject.toLowerCase()
          }
          const response = await routes[operation]!({
            input, subject, traceId: req.traceId, key: headers['idempotency-key']?.toLowerCase() ?? '',
          })
          if (!validResponse(input, response)) throw Error('Response failed contract validation')
          return send(reply, response)
        } finally {
          release()
        }
      },
    })
  }
  async function close() {
    if (draining) return
    draining = true
    let failed = false
    function fail() {
      process.exitCode = 1
      if (!failed) log('shutdown', 'failed')
      failed = true
    }
    // A pending close promise alone cannot keep Node alive after the sockets drain.
    const deadline = setTimeout(() => { fail(); process.exit(1) }, 15000)
    async function attempt(stop: () => void | Promise<unknown>) {
      try { await stop() } catch { fail() }
    }
    // Drain all users of the shared resources even if one close fails.
    await Promise.all([
      attempt(() => app.close()), attempt(() => probes.close()),
      attempt(() => background?.close()), attempt(() => stopMetrics?.()),
    ])
    clearInterval(exporter)
    await attempt(peer.close)
    await attempt(() => traces?.close())
    await attempt(() => db.close())
    if (failed) deadline.unref()
    else {
      clearTimeout(deadline)
      log('shutdown', 'stopped')
    }
  }
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
  await probes.listen({ host: '127.0.0.1', port: 8080 })
  await app.listen({ host: '0.0.0.0', port: 8443 })
  log('startup', 'listening')
}
