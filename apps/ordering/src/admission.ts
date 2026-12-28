const limits = { http: 2, lookup: 1, probe: 1, handler: 2, relay: 1, timer: 1 } as const
const maxWaiters = 16
export type Group = keyof typeof limits | 'cancel'
type Waiter = { group: Group, enter: () => void }

class Gate {
  private waiting: Waiter[] = []
  private preferCancel = true
  constructor(private available: number) {}

  async acquire(group: Group, budget: number) {
    if (this.available > 0) {
      this.available--
      return
    }
    // Keep one place for the first cancellation. A mixed queue can use all places.
    const lookupOnly = group === 'lookup' && this.waiting.every(waiter => waiter.group === 'lookup')
    const limit = lookupOnly ? maxWaiters - 1 : maxWaiters
    if (this.waiting.length >= limit) throw Error('capacity')
    await new Promise<void>((resolve, reject) => {
      const waiter = { group, enter: () => { clearTimeout(timer); resolve() } }
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(waiter), 1)
        reject(Error('capacity'))
      }, budget)
      this.waiting.push(waiter)
    })
  }

  release() {
    const preferred = this.preferCancel ? 'cancel' : 'lookup'
    const index = this.waiting.findIndex(waiter => waiter.group === preferred)
    const [next] = this.waiting.splice(Math.max(0, index), 1)
    if (!next) {
      this.available++
      return
    }
    this.preferCancel = next.group !== 'cancel'
    next.enter()
  }
}

export class Admission {
  private gates = new Map(Object.entries(limits).map(([key, size]) => [key, new Gate(size)]))

  async run<T>(group: Group, task: (remainingMs: number) => Promise<T>, budget = 200) {
    const gate = this.gates.get(group === 'cancel' ? 'lookup' : group)!
    const deadline = performance.now() + budget
    await gate.acquire(group, budget)
    try {
      const remaining = Math.floor(deadline - performance.now())
      if (remaining <= 0) throw Error('capacity')
      return await task(remaining)
    } finally {
      gate.release()
    }
  }
}
