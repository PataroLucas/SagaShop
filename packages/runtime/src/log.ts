import type { HttpOperation } from '@shop/contracts'

type Entry =
  | { operation: HttpOperation | 'unknown', requestId: string, traceId: string, outcome: number, durationMs: number }
  | { operation: 'startup', outcome: 'failed' }
  | { operation: 'shutdown', outcome: 'stopped' | 'failed' }
  | { operation: 'database', outcome: 'disconnected' }

export function log(service: 'proxy' | 'identity' | 'catalog', entry: Entry) {
  const { outcome } = entry
  const level = outcome === 'failed' ? 'error'
    : outcome === 'disconnected' || (typeof outcome === 'number' && outcome >= 500) ? 'warn' : 'info'
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, service, ...entry }) + '\n')
}
