import { request } from 'node:https'

// Fixed private destination. No redirects, incoming headers or response text
// are forwarded. Even the size of a partial-success response is bounded.
export function collector(tls: { ca: Buffer, cert: Buffer, key: Buffer }) {
  return (body: string, signal: AbortSignal) => new Promise<number>((resolve, reject) => {
    const req = request({
      ...tls, host: 'collector', port: 4318, method: 'POST', path: '/v1/traces', signal,
      minVersion: 'TLSv1.2', headers: { 'content-type': 'application/json' },
    }, res => {
      let reply = ''
      res.setEncoding('utf8')
      res.on('error', reject)
      res.on('data', (chunk: string) => {
        if (reply.length + chunk.length > 4096) res.destroy(Error('Oversized collector response'))
        else reply += chunk
      })
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(Error('Export failed'))
        try {
          const result: unknown = JSON.parse(reply)
          if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('Invalid response')
          if (!('partialSuccess' in result)) return resolve(0)
          const partial = result.partialSuccess
          if (!partial || typeof partial !== 'object') throw Error('Invalid partial response')
          const count = 'rejectedSpans' in partial ? Number(partial.rejectedSpans) : 0
          if (!Number.isSafeInteger(count) || count < 0) throw Error('Invalid rejection count')
          resolve(count)
        } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.end(body)
  })
}
