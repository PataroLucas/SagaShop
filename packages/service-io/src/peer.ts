import { AsyncLocalStorage } from 'node:async_hooks'
import { Agent, request } from 'node:https'
import { decodeRequest, readResponse, traceparent, type HttpRequest } from '@shop/contracts'
import { activeSpan } from './traces.js'
import { Failure } from './failure.js'

// HTTP correlation must also work without the optional OTLP collector and schema.
export const httpTrace = new AsyncLocalStorage<string>()

const targets = {
  'POST /internal/v1/introspect': ['identity', 250],
  'GET /internal/v1/products/{sku}': ['catalog', 600],
  'POST /internal/v1/prices': ['catalog', 600],
  'POST /internal/v1/availability': ['inventory', 250],
} as const
type Read = keyof typeof targets

export function peers(service: string, tls: { ca: Buffer, key: Buffer, cert: Buffer }) {
  const agent = new Agent({ ...tls, minVersion: 'TLSv1.2', rejectUnauthorized: true,
    keepAlive: true, maxSockets: 16, maxFreeSockets: 4 })
  async function read(operation: Read, input: HttpRequest) {
    const checked = decodeRequest(operation, input, service)
    if (!checked) throw new Failure('invalid_request')
    const [host, timeout] = targets[operation]
    const [method, template] = operation.split(' ')
    const path = template!.replace('{sku}', checked.params.sku ?? '')
    const span = activeSpan()?.child(operation, 'client')
    const traceId = httpTrace.getStore()
    const parent = span?.header ?? (traceId && traceparent(traceId))
    const headers = parent ? { ...input.headers, traceparent: parent } : input.headers
    return new Promise<unknown>((resolve, reject) => {
      const req = request({ agent, host, port: 8443, path, method, headers,
        signal: AbortSignal.timeout(timeout),
      }, res => {
        const status = res.statusCode ?? 0
        const chunks: Buffer[] = []
        let bytes = 0
        res.on('error', cause => reject(new Failure('dependency_unavailable', { cause })))
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 32768) {
            reject(new Failure(status >= 500 ? 'dependency_unavailable' : 'unexpected'))
            res.destroy()
          } else chunks.push(chunk)
        })
        res.on('end', () => {
          if (status >= 500 || status === 429) return reject(new Failure('dependency_unavailable'))
          const headers = {
            'content-type': res.headers['content-type'] ?? '',
            'cache-control': res.headers['cache-control'] ?? '',
          }
          const response = readResponse(checked, { status, headers, body: Buffer.concat(chunks) })
          if (!response) return reject(new Failure('unexpected'))
          if (status === 200) return resolve(response.body)
          if (host === 'identity' && status === 401) return reject(new Failure('unauthorized'))
          if (operation === 'GET /internal/v1/products/{sku}' && status === 404) return reject(new Failure('not_found'))
          if (operation === 'POST /internal/v1/prices' && status === 422) return reject(new Failure('offer_unavailable'))
          reject(new Failure('unexpected'))
        })
      })
      req.on('error', cause => reject(new Failure('dependency_unavailable', { cause })))
      req.end(input.body)
    }).then(value => {
      span?.end(200)
      return value
    }, (error: unknown) => {
      span?.end('failed', true)
      throw error
    })
  }
  return { read, close: () => agent.destroy() }
}
export type ReadPeer = ReturnType<typeof peers>['read']
