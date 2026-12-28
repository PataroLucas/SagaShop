import { connect, type ChannelModel } from 'amqplib'

// Passive declarations require no configure grants and never publish test messages.
async function checkTopology(model: ChannelModel, degraded: () => void) {
  async function inspect() {
    const channel = await model.createChannel()
    channel.on('error', degraded)
    await channel.checkExchange('ordering.out')
    await channel.checkQueue('ordering.in')
    await channel.close()
  }

  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error('topology timeout')), 1500)
  })
  try {
    await Promise.race([inspect(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export async function orderingBroker(ca: Buffer, password: string, report: (ready: boolean) => void) {
  let available: boolean | undefined
  let current: ChannelModel | undefined
  let timer: NodeJS.Timeout | undefined
  let blocked = false
  let stopping = false
  function update(ready: boolean) {
    if (stopping || available === ready) return
    available = ready
    report(ready)
  }
  const degraded = () => update(false)
  const connection = await connect({
    protocol: 'amqps', hostname: 'broker', port: 5671, vhost: 'shop',
    username: 'ordering', password, heartbeat: 5,
  }, {
    ca, rejectUnauthorized: true, minVersion: 'TLSv1.2', timeout: 1500,
    recovery: {
      waitForConnect: false, initialDelay: 250, maxDelay: 4000, jitter: 0.2,
      setup: (model: ChannelModel) => checkTopology(model, degraded),
    },
  })

  function schedule(model: ChannelModel) {
    timer = setTimeout(async () => {
      try {
        await checkTopology(model, degraded)
        if (current === model && !stopping) {
          update(!blocked)
          schedule(model)
        }
      } catch {
        if (current !== model || stopping) return
        degraded()
        // Recycle this connection only. The recovering wrapper will retry setup.
        await model.close().catch(degraded)
      }
    }, 5000)
  }

  connection.on('connect', model => {
    if (stopping) return
    current = model
    blocked = false
    update(true)
    schedule(model)
  })
  connection.on('disconnect', () => {
    current = undefined
    clearTimeout(timer)
    degraded()
  })
  connection.on('connect-failed', degraded)
  connection.on('error', degraded)
  connection.on('blocked', () => { blocked = true; degraded() })
  connection.on('unblocked', () => { blocked = false })

  return {
    ready: () => !stopping && available === true,
    async close() {
      stopping = true
      clearTimeout(timer)
      await connection.close()
    },
  }
}
