import { readFileSync } from 'node:fs'
import { Agent, request } from 'node:https'
import { httpContracts, problem, readResponse, type CheckedRequest, type HttpResponse } from '@shop/contracts'
import { Capacity, permits } from './permits.js'

export const maxBytes = 32768
export interface Context extends CheckedRequest {
  traceId: string
  authorization: string
}

export const credentials = () => ({
  ca: readFileSync('/run/shop/ca.crt'), cert: readFileSync('/run/shop/server.crt'),
  key: readFileSync('/run/shop/server.key'), minVersion: 'TLSv1.2' as const, rejectUnauthorized: true,
})

export function success(status: number, body?: unknown): HttpResponse {
  return { status, body, headers: { 'cache-control': 'no-store',
    ...(body !== undefined && { 'content-type': 'application/json' }) } }
}

export function upstream(host: 'identity' | 'catalog', budget: number) {
  const agent = new Agent({ ...credentials(), keepAlive: true, maxSockets: 64, maxFreeSockets: 8 })
  const run = permits(64, 0)
  async function call(input: Context) {
    const { operation, params, query, body, authorization, traceId } = input
    const [method, route] = operation.split(' ')
    if (!route) throw Error('Invalid operation')
    const path = route.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) search.set(key, String(value))
    const payload = body && JSON.stringify(body)
    if (payload && Buffer.byteLength(payload) > maxBytes) return problem('body_too_large', traceId)
    const access = httpContracts[operation].access
    const bearer = typeof access === 'string' ? access !== 'public' : operation === 'POST /internal/v1/introspect'
    const invalid = () => problem('unexpected', traceId, { status: 502 })
    try {
      return await run(() => new Promise<HttpResponse>((resolve, reject) => {
        const req = request({
          agent, host, port: 8443, method, path: path + (search.size ? '?' + search : ''),
          signal: AbortSignal.timeout(budget), headers: {
            'x-trace-id': traceId, ...(bearer && { authorization }),
            ...(payload && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
          },
        }, res => {
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > maxBytes) {
              resolve(invalid())
              res.destroy()
            } else chunks.push(chunk)
          })
          res.on('error', reject)
          res.on('end', () => {
            const headers: Record<string, string> = {}
            for (const name of ['content-type', 'cache-control', 'retry-after']) {
              const value = res.headers[name]
              if (typeof value === 'string') headers[name] = value
            }
            const response = { status: res.statusCode ?? 0, headers, body: size ? Buffer.concat(chunks) : undefined }
            resolve(readResponse(input, response) ?? invalid())
          })
        })
        req.on('error', reject)
        req.end(payload)
      }), budget)
    } catch (error) {
      if (error instanceof Capacity) throw error
      // The server may already have committed a write when the response was lost.
      if (operation.startsWith('GET ') || operation.includes('/internal/')) {
        return problem('dependency_unavailable', traceId, { retryAfter: 1 })
      }
      return problem('unexpected', traceId, { status: 504 })
    }
  }
  return { call, close: () => agent.destroy() }
}
