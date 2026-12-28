import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { orderingBroker } from './broker.js'
import { orderingDatabase } from './database.js'
import { health } from './health.js'

const write = (line: string) => process.stdout.write(line + '\n')

function event(operation: string, outcome: string, level = 'info') {
  write(JSON.stringify({ time: new Date().toISOString(), service: 'ordering', level, operation, outcome }))
}

function password(name: 'db' | 'broker') {
  const value = readFileSync('/run/shop/' + name, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(value)) throw Error('Invalid credential')
  return value
}

async function start() {
  const ca = readFileSync('/run/shop/ca.crt')
  if (!new X509Certificate(ca).ca) throw Error('Invalid CA')
  const dbPassword = password('db')
  const brokerPassword = password('broker')
  const db = orderingDatabase(ca, dbPassword, () => event('database', 'disconnected', 'warn'))
  const broker = await orderingBroker(ca, brokerPassword, ready =>
    event('broker', ready ? 'ready' : 'degraded', ready ? 'info' : 'warn'))
  const { server, drain } = health(db.ready, broker.ready, write)

  let stopping = false
  async function stop() {
    if (stopping) return
    stopping = true
    drain()
    event('shutdown', 'draining')
    // Leave three seconds before Compose's hard stop, including stuck sockets.
    setTimeout(() => {
      event('shutdown', 'timeout', 'error')
      process.exit(1)
    }, 15_000).unref()

    for (const close of [() => server.close(), broker.close, db.close]) {
      try {
        await close()
      } catch {
        event('shutdown', 'close_failed', 'error')
        process.exitCode = 1
      }
    }
    event('shutdown', 'stopped')
  }

  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    await server.listen({ host: '0.0.0.0', port: 8080 })
    event('startup', 'listening')
  } catch {
    await stop()
    throw Error('Listen failed')
  }
}

start().catch(() => {
  event('startup', 'failed', 'error')
  process.exitCode = 1
})
