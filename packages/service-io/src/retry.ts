import { setTimeout as delay } from 'node:timers/promises'
import { Failure } from './failure.js'

// Only raised after an explicit ROLLBACK succeeded. A lost COMMIT never gets this type.
export class RolledBack extends Failure {
  constructor(cause?: unknown) { super('retry_later', { cause }) }
}

export async function retryDelivery<T>(attempt: () => Promise<T>, onRetry?: () => void): Promise<T> {
  const deadline = performance.now() + 200
  for (let retries = 0; ; retries++) {
    try {
      return await attempt()
    } catch (error) {
      const wait = 10 * (2 ** retries) * (0.5 + Math.random())
      if (!(error instanceof RolledBack) || retries >= 2 || performance.now() + wait >= deadline) throw error
      await delay(wait)
      if (performance.now() >= deadline) throw error
      onRetry?.()
    }
  }
}

export class Reconnect {
  private base = 250
  reset() { this.base = 250 }
  next(random = Math.random()) {
    const ms = this.base * (0.8 + random * 0.4)
    this.base = Math.min(30000, this.base * 2)
    return Math.min(30000, ms)
  }
}
