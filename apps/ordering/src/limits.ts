import { Failure } from '@shop/service-io'

// Fixed one-minute windows for this replica. Remove expired buckets in insertion order.
export function minuteLimit(limit: number) {
  const windows = new Map<string, { until: number, count: number }>()
  return (subject: string) => {
    const now = performance.now()
    for (const [id, bucket] of windows) {
      if (bucket.until > now) break
      windows.delete(id)
    }
    let bucket = windows.get(subject)
    if (!bucket) {
      if (windows.size >= 10000) throw new Failure('retry_later')
      bucket = { until: now + 60000, count: 0 }
      windows.set(subject, bucket)
    }
    if (bucket.count >= limit) {
      throw new Failure('rate_limited', { retryAfter: Math.ceil((bucket.until - now) / 1000) })
    }
    bucket.count++
  }
}
