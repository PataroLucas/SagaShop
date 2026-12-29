import { randomBytes } from 'node:crypto'

export type Parent = { traceId: string, spanId: string, sampled: boolean }

export function parseParent(value: unknown): Parent | undefined {
  if (typeof value !== 'string' || value.length !== 55) return
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(00|01)$/.exec(value)
  if (!match || /^0+$/.test(match[1]!) || /^0+$/.test(match[2]!)) return
  return { traceId: match[1]!, spanId: match[2]!, sampled: match[3] === '01' }
}

export function traceparent(traceId: string) {
  return '00-' + traceId + '-' + randomBytes(8).toString('hex') + '-01'
}
