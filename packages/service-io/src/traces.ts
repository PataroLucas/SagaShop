import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import type { Envelope } from '@shop/contracts'
import type { Owner } from './outbox.js'

const kinds = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 }
type Kind = keyof typeof kinds
type Parent = { traceId: string, spanId: string, sampled: boolean }
const context = new AsyncLocalStorage<Span>()
export const activeSpan = () => context.getStore()

export function parseParent(value: unknown): Parent | undefined {
  if (typeof value !== 'string' || value.length !== 55) return
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-(00|01)$/.exec(value)
  if (!match || /^0+$/.test(match[1]!) || /^0+$/.test(match[2]!)) return
  return { traceId: match[1]!, spanId: match[2]!, sampled: match[3] === '01' }
}

const attribute = (key: string, value: string) => ({ key, value: { stringValue: value } })
const nanos = () => BigInt(Date.now()) * 1_000_000n

export class Span {
  readonly spanId = randomBytes(8).toString('hex')
  readonly traceId: string
  readonly header: string
  private readonly start = nanos()
  private readonly clock = process.hrtime.bigint()
  private ended = false
  private orderId: string | undefined
  private opId: string | undefined
  private previous: Parent | undefined

  constructor(private traces: Traces, private name: string, private kind: Kind, private parent?: Parent) {
    this.traceId = parent?.traceId ?? randomBytes(16).toString('hex')
    this.header = '00-' + this.traceId + '-' + this.spanId + (parent?.sampled === false ? '-00' : '-01')
  }

  child(name: string, kind: Kind) { return this.traces.start(name, kind, this.header) }
  run<T>(work: () => T) { return context.run(this, work) }

  order(id: unknown) {
    if (typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) this.orderId = id
  }

  message(message: Envelope) {
    this.name = (this.kind === 'producer' ? 'send ' : 'receive ') + message.type
    this.order(message.orderId)
    this.opId = message.opId
  }

  replay(original: unknown) { this.previous = parseParent(original) }

  end(outcome: string | number, failed = false) {
    if (this.ended || this.parent?.sampled === false) return
    this.ended = true
    this.traces.record({
      traceId: this.traceId, spanId: this.spanId, parentSpanId: this.parent?.spanId,
      name: this.name, kind: kinds[this.kind], flags: 1, startTimeUnixNano: this.start.toString(),
      endTimeUnixNano: (this.start + process.hrtime.bigint() - this.clock).toString(),
      attributes: [attribute('shop.outcome', String(outcome)),
        ...(this.orderId ? [attribute('shop.order_id', this.orderId)] : []),
        ...(this.opId ? [attribute('shop.operation_id', this.opId)] : [])],
      links: this.previous ? [{ traceId: this.previous.traceId, spanId: this.previous.spanId }] : [],
      status: { code: failed ? 2 : 0 },
    })
  }
}

type Sink = (body: string, signal: AbortSignal) => Promise<number>

// Manual OTLP/HTTP JSON instrumentation. Export only completed spans, off the
// request path. The collector is local and the lab samples every new trace.
export class Traces {
  private readonly queue: object[] = []
  private dropped = 0
  private pending: Promise<void> | undefined
  private closed = false
  constructor(private service: Owner, private sink: Sink) {}

  start(name: string, kind: Kind, header?: unknown) {
    return new Span(this, name, kind, parseParent(header))
  }

  stats() { return { queued: this.queue.length, dropped: this.dropped } }

  record(span: object) {
    if (this.closed || this.queue.length >= 512) this.dropped++
    else this.queue.push(span)
  }

  flush() {
    if (this.pending) return this.pending
    if (!this.queue.length) return Promise.resolve()
    this.pending = this.send(this.queue.splice(0, 64)).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async send(batch: object[]) {
    const body = JSON.stringify({ resourceSpans: [{
      resource: { attributes: [attribute('service.name', this.service)] },
      scopeSpans: [{ scope: { name: '@shop/service-io' }, spans: batch }],
    }] })
    try {
      const rejected = await this.sink(body, AbortSignal.timeout(500))
      this.dropped += Math.min(batch.length, rejected)
    } catch {
      // Ambiguous export is counted as loss. Never requeue or log collector text.
      this.dropped += batch.length
    }
  }

  async close() {
    this.closed = true
    await this.pending
    await this.flush()
    this.dropped += this.queue.length
    this.queue.length = 0
  }
}
