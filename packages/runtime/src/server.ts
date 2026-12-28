import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { TLSSocket } from 'node:tls'
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { decodeRequest, httpContracts, problem, validResponse, type HttpOperation, type HttpResponse } from '@shop/contracts'
import { credentials, maxBytes, type Context } from './transport.js'
import { Capacity } from './permits.js'

declare module 'fastify' {
  interface FastifyContextConfig { operation?: HttpOperation }
  interface FastifyRequest { caller: string | null }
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

function admission(service: Service) {
  const edge = service.name === 'proxy'
  const operations = Object.keys(service.routes) as HttpOperation[]
  const peers = [...new Set(operations.flatMap(callers))]
  return (req: FastifyRequest, operation?: HttpOperation): HttpResponse | undefined => {
    const retryAfter = service.limit?.(req.ip, operation)
    if (retryAfter) return problem('rate_limited', req.id, { retryAfter })
    const allowed = operation ? callers(operation) : peers
    const caller = edge ? 'proxy' : req.raw.socket instanceof TLSSocket && peer(req.raw.socket, allowed)
    if (!caller) return problem('forbidden', req.id)
    req.caller = caller

    const headers = req.raw.headersDistinct
    if ((edge && !/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(req.headers.host ?? '')) ||
        headers.host?.length !== 1 || headers.cookie ||
        (headers.authorization?.length ?? 0) > 1 || (headers['content-type']?.length ?? 0) > 1 ||
        !req.url.startsWith('/') || req.url.includes('#') || req.url.length > 4096) {
      return problem('invalid_request', req.id)
    }
    if (headers['content-encoding']) return problem('unsupported_media', req.id)
    if (!operation) return undefined
    const { access, body } = httpContracts[operation]
    if (!body && (headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) > 0)) {
      return problem('invalid_request', req.id)
    }
    const needsUser = typeof access === 'string' ? access !== 'public' : operation === 'POST /internal/v1/introspect'
    if (needsUser && !/^Bearer [a-z0-9._~+/-]+=*$/i.test(req.headers.authorization ?? '')) {
      return problem('unauthorized', req.id)
    }
    if (body && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      return problem('unsupported_media', req.id)
    }
    return undefined
  }
}

async function start(service: Service) {
  const admit = admission(service)
  const edge = service.name === 'proxy'
  const log = (fields: object) => process.stdout.write(JSON.stringify({
    time: new Date().toISOString(), service: service.name, ...fields,
  }) + '\n')
  const app = fastify({
    https: { ...credentials(), requestCert: !edge, rejectUnauthorized: !edge, handshakeTimeout: 2000 },
    genReqId: req => {
      const trace = req.headers['x-trace-id']
      return !edge && typeof trace === 'string' && /^[a-f0-9]{32}$/.test(trace) ? trace : randomBytes(16).toString('hex')
    },
    frameworkErrors(_error, req, reply) {
      // Malformed URLs and overlong parameters bypass Fastify's request hooks.
      send(reply, admit(req) ?? problem('invalid_request', req.id))
    },
    requestIdHeader: false, exposeHeadRoutes: false, bodyLimit: maxBytes, requestTimeout: 2000,
    connectionTimeout: 2500, keepAliveTimeout: 5000, forceCloseConnections: 'idle',
    routerOptions: { maxParamLength: 128 },
  })
  app.decorateRequest('caller', null)
  app.addHook('onRequest', async (req, reply) => {
    const operation = req.routeOptions.config?.operation
    const rejected = admit(req, operation)
    if (rejected) return send(reply, rejected)
    if (!operation) return send(reply, problem('not_found', req.id))
  })
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
  app.setErrorHandler((error, req, reply) => {
    const code = error instanceof Error && 'code' in error ? error.code : ''
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') return send(reply, problem('body_too_large', req.id))
    if (error instanceof Capacity) return send(reply, problem('retry_later', req.id, { retryAfter: 1 }))
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 400) {
      return send(reply, problem('invalid_request', req.id))
    }
    return send(reply, problem('unexpected', req.id))
  })
  app.addHook('onResponse', async (req, reply) => {
    log({ operation: req.routeOptions.url ?? 'unknown', traceId: req.id, status: reply.statusCode,
      elapsedMs: Math.round(reply.elapsedTime) })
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
        if (!req.caller) return send(reply, problem('forbidden', req.id))
        const authorization = req.headers.authorization ?? ''
        const headers: Record<string, string> = {}
        if (req.headers.authorization !== undefined) headers.authorization = authorization
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
        const checked = decodeRequest(operation, {
          params: req.params as Record<string, string>, query: req.query as Record<string, string>, headers,
          ...(spec.body && Buffer.isBuffer(req.body) && { body: req.body }),
        }, req.caller)
        if (!checked) return send(reply, problem('invalid_request', req.id))
        const result = await handle({ ...checked, authorization, traceId: req.id })
        return send(reply, validResponse(checked, result) ? result : problem('unexpected', req.id))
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
      log({ event: 'stopped' })
    } catch {
      log({ event: 'shutdown_failed' })
      process.exitCode = 1
    }
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}

export function serve(service: Service) {
  start(service).catch(() => {
    process.stderr.write(JSON.stringify({ service: service.name, event: 'startup_failed' }) + '\n')
    process.exit(1)
  })
}
