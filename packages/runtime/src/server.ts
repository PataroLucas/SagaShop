import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { TLSSocket } from 'node:tls'
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { decodeRequest, httpContracts, parseParent, problem, requestError, validResponse, type HttpOperation, type HttpResponse } from '@shop/contracts'
import { credentials, maxBytes, type Context } from './transport.js'
import { log } from './log.js'
import { Capacity } from './permits.js'

declare module 'fastify' {
  interface FastifyContextConfig { operation?: HttpOperation }
  interface FastifyRequest {
    caller: string | null
    traceId: string
  }
}

type Handler = (request: Context) => Promise<HttpResponse>
export type Routes = Partial<Record<HttpOperation, Handler>>
interface Service {
  name: 'proxy' | 'identity' | 'catalog'
  routes: Routes
  limit?: (ip: string, operation: HttpOperation | undefined) => number
  ready?: () => Promise<boolean>
  close: () => Promise<void> | void
}

function send(reply: FastifyReply, result: HttpResponse) {
  return reply.code(result.status).headers(result.headers ?? {}).header('cache-control', 'no-store').send(result.body)
}

function peer(socket: TLSSocket, allowed: readonly string[]) {
  const cert = socket.authorized && socket.getPeerX509Certificate()
  return cert && allowed.find(host => cert.checkHost(host, { wildcards: false, subject: 'never' }) === host)
}

function callers(operation: HttpOperation): readonly string[] {
  const { access } = httpContracts[operation]
  return typeof access === 'string' ? ['proxy'] : access
}

const newId = () => randomBytes(16).toString('hex')

function admission(service: Service) {
  const edge = service.name === 'proxy'
  const operations = Object.keys(service.routes) as HttpOperation[]
  const peers = [...new Set(operations.flatMap(callers))]
  return (req: FastifyRequest, operation?: HttpOperation): HttpResponse | undefined => {
    const allowed = operation ? callers(operation) : peers
    const caller = edge ? 'proxy' : req.raw.socket instanceof TLSSocket && peer(req.raw.socket, allowed)
    const headers = req.raw.headersDistinct
    const parent = headers.traceparent?.length === 1 && parseParent(headers.traceparent[0])
    req.traceId = !edge && caller && parent ? parent.traceId : newId()
    const retryAfter = service.limit?.(req.ip, operation)
    if (retryAfter) return problem('rate_limited', req.traceId, { retryAfter })
    if (!caller) return problem('forbidden', req.traceId)
    req.caller = caller

    if ((edge && !/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(req.headers.host ?? '')) ||
        headers.host?.length !== 1 || headers.cookie ||
        ['authorization', 'content-type', 'idempotency-key'].some(name => (headers[name]?.length ?? 0) > 1) ||
        !req.url.startsWith('/') || req.url.includes('#') || req.url.length > 4096) {
      return problem('invalid_request', req.traceId)
    }
    if (headers['content-encoding']) return problem('unsupported_media', req.traceId)
    if (!operation) return undefined
    const { access, body } = httpContracts[operation]
    if (!body && (headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0)) {
      return problem('invalid_request', req.traceId)
    }
    const needsUser = typeof access === 'string' ? access !== 'public' : operation === 'POST /internal/v1/introspect'
    if (needsUser && !/^Bearer [a-z0-9._~+/-]+=*$/i.test(req.headers.authorization ?? '')) {
      return problem('unauthorized', req.traceId)
    }
    if (body && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      return problem('unsupported_media', req.traceId)
    }
    return undefined
  }
}

async function start(service: Service) {
  const admit = admission(service)
  const edge = service.name === 'proxy'
  function record(req: FastifyRequest, reply: FastifyReply, operation?: HttpOperation) {
    log(service.name, {
      operation: operation ?? 'unknown', requestId: req.id, traceId: req.traceId,
      outcome: reply.statusCode, durationMs: Math.round(reply.elapsedTime),
    })
  }
  const app = fastify({
    https: { ...credentials(), requestCert: !edge, rejectUnauthorized: !edge, handshakeTimeout: 2000 },
    genReqId: newId,
    frameworkErrors(_error, req, reply) {
      // Malformed URLs and overlong parameters bypass Fastify's request hooks.
      send(reply, admit(req) ?? problem('invalid_request', req.traceId))
      record(req, reply)
    },
    requestIdHeader: false, exposeHeadRoutes: false, bodyLimit: maxBytes, requestTimeout: 2000,
    connectionTimeout: 2500, keepAliveTimeout: 5000, forceCloseConnections: 'idle',
    routerOptions: { maxParamLength: 128 },
  })
  app.decorateRequest('caller', null)
  app.decorateRequest('traceId', '')
  app.addHook('onRequest', async (req, reply) => {
    const operation = req.routeOptions.config?.operation
    const rejected = admit(req, operation)
    if (rejected) return send(reply, rejected)
    if (!operation) return send(reply, problem('not_found', req.traceId))
  })
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  app.setErrorHandler((error, req, reply) => {
    const code = error instanceof Error && 'code' in error ? error.code : ''
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') return send(reply, problem('body_too_large', req.traceId))
    if (error instanceof Capacity) return send(reply, problem('retry_later', req.traceId, { retryAfter: 1 }))
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 400) {
      return send(reply, problem('invalid_request', req.traceId))
    }
    return send(reply, problem('unexpected', req.traceId))
  })
  app.addHook('onResponse', async (req, reply) => {
    record(req, reply, req.routeOptions.config?.operation)
  })
  for (const [operation, handle] of Object.entries(service.routes) as [HttpOperation, Handler][]) {
    const spec = httpContracts[operation]
    if (edge && typeof spec.access !== 'string') throw Error('Private operation on proxy')
    const [method, path] = operation.split(' ')
    if (!path) throw Error('Missing path')
    app.route({
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE', url: path.replace(/\{(\w+)\}/g, ':$1'),
      config: { operation },
      async handler(req, reply) {
        if (!req.caller) return send(reply, problem('forbidden', req.traceId))
        const authorization = req.headers.authorization ?? ''
        const headers: Record<string, string> = {}
        if (req.headers.authorization !== undefined) headers.authorization = authorization
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
        const idempotencyKey = req.raw.headersDistinct['idempotency-key']?.[0]
        if (idempotencyKey !== undefined) headers['idempotency-key'] = idempotencyKey
        const body = spec.body && Buffer.isBuffer(req.body) ? req.body : undefined
        const checked = decodeRequest(operation, {
          params: req.params as Record<string, string>, query: req.query as Record<string, string>, headers,
          ...(body && { body }),
        }, req.caller)
        if (!checked) return send(reply, problem(requestError(operation, body), req.traceId))
        const result = await handle({ ...checked, authorization, traceId: req.traceId,
          ...(spec.key && idempotencyKey && { idempotencyKey }) })
        return send(reply, validResponse(checked, result) ? result : problem('unexpected', req.traceId))
      },
    })
  }

  let draining = false
  const probe = createServer(async (req, res) => {
    let ready = !draining
    if (ready && req.url === '/ready' && service.ready) {
      try { ready = await service.ready() } catch { ready = false }
    }
    res.statusCode = req.url !== '/ready' && req.url !== '/live' ? 404 : ready ? 200 : 503
    res.end()
  })
  if (service.ready && !await service.ready()) throw Error('Schema unavailable')
  await app.listen({ host: '0.0.0.0', port: 8443 })
  probe.listen(8080, '127.0.0.1')
  const stop = async () => {
    if (draining) return
    draining = true
    setTimeout(() => process.exit(1), 15_000).unref()
    probe.close()
    try {
      await app.close()
      await service.close()
      log(service.name, { operation: 'shutdown', outcome: 'stopped' })
    } catch {
      log(service.name, { operation: 'shutdown', outcome: 'failed' })
      process.exitCode = 1
    }
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

export function serve(service: Service) {
  start(service).catch(() => {
    log(service.name, { operation: 'startup', outcome: 'failed' })
    process.exit(1)
  })
}
