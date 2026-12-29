import { TLSSocket } from 'node:tls'
import { createServer } from 'node:https'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { Database } from './database.js'
import type { Owner } from './outbox.js'
import type { Traces } from './traces.js'

const gauges = ['outbox_pending', 'outbox_oldest_seconds', 'outbox_parked', 'quarantine', 'compensating',
  'compensation_oldest_seconds', 'saga_oldest_seconds', 'invariant_mismatches', 'overdue_holds', 'expirations_total']

export async function serveMetrics(owner: Owner, db: Database, traces: Traces,
  tls: { ca: Buffer, key: Buffer, cert: Buffer }) {
  const loop = monitorEventLoopDelay({ resolution: 10 })
  loop.enable()
  let delay = 0
  let snapshot = ''
  let sampled = -Infinity
  let pending: Promise<void> | undefined
  async function sample() {
    delay = loop.percentile(99) / 1e9
    loop.reset()
    try {
      const row = await db.snapshot(owner)
      if (!row) return
      snapshot = gauges.filter(name => row[name] !== undefined)
        .map(name => 'shop_' + name + ' ' + Number(row[name]) + '\n').join('')
      sampled = performance.now()
    } catch {
      // A failed or stale sample must not be reported as zero mismatches.
      sampled = -Infinity
    }
  }
  const timer = setInterval(() => {
    if (!pending) pending = sample().finally(() => { pending = undefined })
  }, 2000).unref()

  const server = createServer({ ...tls, requestCert: true, rejectUnauthorized: true,
    minVersion: 'TLSv1.2', requestTimeout: 2000, headersTimeout: 2000, handshakeTimeout: 2000 }, (req, res) => {
    if (!(req.socket instanceof TLSSocket) || !req.socket.authorized ||
      !req.socket.getPeerX509Certificate()?.checkHost('prometheus', { subject: 'never', wildcards: false })) {
      res.writeHead(403).end()
      return
    }
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end()
      return
    }
    const stats = traces.stats()
    const fresh = performance.now() - sampled < 6500
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' })
    res.end(db.metrics!.render() +
      'shop_loop_p99_seconds ' + delay + '\n' +
      'shop_heap_bytes ' + process.memoryUsage().heapUsed + '\n' +
      'shop_trace_queued ' + stats.queued + '\n' +
      'shop_trace_dropped_total ' + stats.dropped + '\n' +
      'shop_snapshot_up ' + Number(fresh) + '\n' + (fresh ? snapshot : ''))
  })
  server.maxConnections = 8
  server.setTimeout(3000)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(9464, '0.0.0.0', () => { server.off('error', reject); resolve() })
  })
  return async () => {
    clearInterval(timer)
    loop.disable()
    server.close()
    server.closeAllConnections()
    await pending
  }
}
