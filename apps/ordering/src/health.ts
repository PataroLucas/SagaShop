import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'

export function health(db: () => Promise<boolean>, broker: () => boolean, write: (line: string) => void) {
  const server = Fastify({
    logger: false, requestIdHeader: false, genReqId: () => randomUUID(),
    connectionTimeout: 2000, requestTimeout: 2000, bodyLimit: 1024,
    exposeHeadRoutes: false, forceCloseConnections: 'idle',
  })
  let draining = false
  server.addHook('onResponse', async (request, reply) => {
    write(JSON.stringify({
      time: new Date().toISOString(), level: reply.statusCode >= 500 ? 'warn' : 'info',
      service: 'ordering', operation: request.routeOptions.url ?? 'unknown',
      requestId: request.id, traceId: request.id.replaceAll('-', ''),
      outcome: reply.statusCode, durationMs: Math.round(reply.elapsedTime),
    }))
  })
  server.setNotFoundHandler((_, reply) => reply.code(404).send({ error: 'not_found' }))
  server.setErrorHandler((_, __, reply) => reply.code(500).send({ error: 'unexpected' }))
  server.get('/live', async () => ({ live: true }))
  for (const route of ['/ready', '/workers/ready']) {
    server.get(route, async (_, reply) => {
      const database = !draining && await db().catch(() => false)
      const messaging = broker()
      const ready = !draining && database && (route === '/ready' || messaging)
      return reply.header('cache-control', 'no-store').code(ready ? 200 : 503)
        .send({ ready, broker: messaging ? 'ready' : 'degraded' })
    })
  }
  return { server, drain() { draining = true } }
}
