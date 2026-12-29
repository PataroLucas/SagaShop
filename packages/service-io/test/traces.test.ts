import { expect, it } from 'vitest'
import { parseParent } from '@shop/contracts'
import { Traces, activeSpan } from '../src/traces.js'

const parent = '00-11111111111111111111111111111111-2222222222222222-01'

it('carries a valid sampled W3C parent across concurrent requests and exports only diagnostic fields', async () => {
  const batches: string[] = []
  const traces = new Traces('ordering', async body => { batches.push(body); return 0 })
  try {
    const server = traces.start('POST /v1/orders', 'server', parent)
    const other = traces.start('POST /v1/orders', 'server', 'not-a-parent')
    const client = server.child('POST /internal/v1/introspect', 'client')
    await Promise.all([server, other, client].map(span => span.run(async () => {
      await Promise.resolve()
      expect(activeSpan()).toBe(span)
      span.end(202)
    })))
    expect(activeSpan()).toBeUndefined()
    expect(other.traceId).not.toBe(server.traceId)
    expect(client.traceId).toBe(server.traceId)
    expect(parseParent(client.header)?.spanId).toBe(client.spanId)
    await traces.flush()
    const spans = JSON.parse(batches[0]!).resourceSpans[0].scopeSpans[0].spans
    expect(spans).toContainEqual(expect.objectContaining({ kind: 2, traceId: '1'.repeat(32), parentSpanId: '2'.repeat(16) }))
    expect(spans).toContainEqual(expect.objectContaining({ kind: 3, parentSpanId: server.spanId }))
    expect(batches.join()).not.toContain('not-a-parent')
    for (const bad of [null, [parent], parent + ' ', parent.replaceAll('1', '0'), parent.replaceAll('2', '0'), parent + '\n']) {
      expect(parseParent(bad)).toBeUndefined()
    }
  } finally { await traces.close() }
})

it('bounds a stalled exporter to one batch and 512 queued spans, counts losses and resumes', async () => {
  const held = Promise.withResolvers<number>()
  let calls = 0
  const traces = new Traces('inventory', async (_, signal) => {
    if (++calls === 1) {
      signal.addEventListener('abort', () => held.reject(Error('timeout')), { once: true })
      return held.promise
    }
    return 2
  })
  const emit = () => traces.start('GET /ready', 'server').end(200)
  emit()
  const pending = traces.flush()
  for (let i = 0; i < 520; i++) emit()
  const concurrent = traces.flush()
  expect(calls).toBe(1)
  expect(traces.stats()).toEqual({ queued: 512, dropped: 8 })
  await Promise.all([pending, concurrent])
  await traces.flush()
  expect(calls).toBe(2)
  expect(traces.stats()).toEqual({ queued: 448, dropped: 11 })
  await traces.close()
  expect(traces.stats()).toEqual({ queued: 0, dropped: 397 })
})
