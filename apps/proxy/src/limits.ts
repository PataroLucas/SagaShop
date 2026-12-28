import { httpContracts, type HttpOperation } from '@shop/contracts'

export function sourceLimit(maxSources: number) {
  const sources = new Map<string, { end: number, total: number, login: number, signup: number, read: number }>()
  return (address: string, op: HttpOperation | undefined, now = performance.now()) => {
    // Windows have a fixed lifetime, so insertion order is expiration order.
    for (const [key, value] of sources) {
      if (value.end > now) break
      sources.delete(key)
    }
    let window = sources.get(address)
    if (!window) {
      if (sources.size >= maxSources) return 1
      window = { end: now + 60_000, total: 0, login: 0, signup: 0, read: 0 }
      sources.set(address, window)
    }
    const blocked = ++window.total > 300 ||
      (op === 'POST /v1/sessions' && ++window.login > 30) ||
      (op === 'POST /v1/users' && ++window.signup > 10) ||
      (op?.startsWith('GET ') && httpContracts[op].access === 'public' && ++window.read > 120)
    return blocked ? Math.ceil((window.end - now) / 1000) : 0
  }
}
