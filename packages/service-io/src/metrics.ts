import { httpContracts } from '@shop/contracts'
import type { Slot } from './database.js'

const routes = new Set(Object.keys(httpContracts).map(route => route.replace('{sku}', ':sku').replace('{id}', ':id')))
const bounds = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2]
type DeliveryEvent = 'redelivered' | 'duplicate' | 'processed' | 'quarantined' | 'handler_retry' |
  'confirmed' | 'returned' | 'parked' | 'nack' | 'invalid' | 'stale' | 'relay_retry' | 'consumer_retry' | 'local_retry'

// Only bounded sets of labels can reach this registry. A scrape reads a
// snapshot of memory and never calls the broker or performs a database query.
export class Metrics {
  private readonly values = new Map<string, number>()

  constructor() {
    this.add('shop_http_completed_total', 0)
    this.add('shop_http_unexpected_total', 0)
    this.add('shop_deliveries_total{outcome="returned"}', 0)
    this.busy('relay', 0)
    this.busy('consumer', 0)
  }

  busy(worker: 'relay' | 'consumer', ms: number) {
    this.add(`shop_worker_busy_seconds_total{worker="${worker}"}`, ms / 1000)
  }

  private add(name: string, delta = 1) { this.values.set(name, (this.values.get(name) ?? 0) + delta) }

  private observe(name: string, label: string, ms: number) {
    const seconds = ms / 1000
    for (const le of bounds) this.add(`${name}_bucket{${label},le="${le}"}`, seconds <= le ? 1 : 0)
    this.add(`${name}_bucket{${label},le="+Inf"}`)
    this.add(`${name}_sum{${label}}`, seconds)
    this.add(`${name}_count{${label}}`)
  }

  http(method: string, path: string, status: number, ms: number) {
    if (['/live', '/ready', '/workers/ready'].includes(path)) return
    this.add('shop_http_completed_total')
    if (status === 408 || status === 429 || status >= 500) this.add('shop_http_unexpected_total')
    const operation = method + ' ' + path
    const route = routes.has(operation) ? operation : 'unknown'
    const label = `route="${route}"`
    this.add(`shop_http_requests_total{${label},status="${Math.floor(status / 100)}xx"}`)
    this.observe('shop_http_duration_seconds', label, ms)
  }

  waiting(slot: Slot) { this.add(`shop_pool_waiting{slot="${slot}"}`) }
  acquired(slot: Slot, ms: number) {
    this.add(`shop_pool_waiting{slot="${slot}"}`, -1)
    this.add(`shop_pool_active{slot="${slot}"}`)
    this.observe('shop_pool_wait_seconds', `slot="${slot}"`, ms)
  }
  missed(slot: Slot, timeout: boolean) {
    this.add(`shop_pool_waiting{slot="${slot}"}`, -1)
    this.add(`shop_pool_${timeout ? 'timeouts' : 'rejections'}_total{slot="${slot}"}`)
  }
  released(slot: Slot) { this.add(`shop_pool_active{slot="${slot}"}`, -1) }
  event(outcome: DeliveryEvent) { this.add(`shop_deliveries_total{outcome="${outcome}"}`) }

  private depth: number | undefined
  queue(depth?: number) { this.depth = depth }

  render() {
    const queue = this.depth === undefined ? '' : 'shop_queue_ready ' + this.depth + '\n'
    return queue + Array.from(this.values, ([key, value]) => key + ' ' + value + '\n').join('')
  }
}
