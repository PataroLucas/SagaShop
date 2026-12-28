export class Capacity extends Error {
  constructor() { super('capacity') }
}

export function permits(max: number, queued: number) {
  let available = max
  const waiting = new Set<() => void>()
  function release() {
    const next = waiting.values().next().value
    if (next) next()
    else available++
  }

  return async function run<T>(work: (remaining: number) => Promise<T>, timeoutMs: number): Promise<T> {
    const deadline = performance.now() + timeoutMs
    if (available > 0) available--
    else {
      if (waiting.size >= queued) throw new Capacity()
      await new Promise<void>((resolve, reject) => {
        const resume = () => {
          clearTimeout(timer)
          waiting.delete(resume)
          resolve()
        }
        const timer = setTimeout(() => {
          waiting.delete(resume)
          reject(new Capacity())
        }, timeoutMs)
        waiting.add(resume)
      })
    }
    try {
      const remaining = deadline - performance.now()
      if (remaining <= 0) throw new Capacity()
      return await work(remaining)
    } finally {
      release()
    }
  }
}
