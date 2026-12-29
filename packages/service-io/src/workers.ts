import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { connect, type Channel, type ChannelModel, type ConfirmChannel, type Message } from 'amqplib'
import type { Delivery } from '@shop/contracts'
import type { Database } from './database.js'
import type { Owner } from './outbox.js'
import { activeSpan, type Traces } from './traces.js'
import { Reconnect } from './retry.js'
import { relayOne, type Publish } from './relay.js'

export type Consumer = (db: Database, delivery: Delivery) => Promise<string>
export type Jobs = { consume?: Consumer, sweep?: (db: Database) => Promise<number> }

function publisher(channel: ConfirmChannel, owner: Owner): Publish {
  return row => new Promise((resolve, reject) => {
    let returned = false
    const mark = (message: Message) => {
      if (message.properties.messageId === row.message_id) returned = true
    }
    function finish() {
      channel.off('return', mark)
      clearTimeout(timer)
    }
    const timer = setTimeout(() => {
      finish()
      if (returned) resolve('returned')
      else reject(Error('Missing confirm'))
    }, 2000)
    channel.on('return', mark)
    try {
      const span = activeSpan()
      channel.publish(owner + '.out', row.route, Buffer.from(row.envelope), {
        ...(span ? { headers: { traceparent: span.header } } : {}),
        persistent: true, mandatory: true, messageId: row.message_id, contentType: 'application/json',
      }, (error: unknown) => {
        finish()
        resolve(returned ? 'returned' : error ? 'nack' : 'confirmed')
      })
    } catch (error) {
      finish()
      reject(error)
    }
  })
}

export function workers(db: Database, owner: Owner, jobs: Jobs, traces?: Traces) {
  const credentials = {
    ca: readFileSync('/run/shop/broker-ca.crt'),
    password: readFileSync('/run/shop/broker', 'utf8').trim(),
  }
  if (!/^[a-f0-9]{64}$/.test(credentials.password)) throw Error('Invalid broker credential')
  const log = (operation: string, outcome: string) => process.stdout.write(JSON.stringify({
    time: new Date().toISOString(), level: 'warn', service: owner, operation, outcome,
  }) + '\n')
  const stop = new AbortController()
  const { signal } = stop
  async function pause(ms: number) {
    try { await delay(ms, undefined, { signal }) } catch (error) {
      if (!signal.aborted) throw error
    }
  }
  const pending = new Set<Promise<void>>()
  let publishing = false
  let consuming = !jobs.consume

  async function intake(channel: Channel, consume: Consumer, fail: () => void, paused: () => boolean, retry: Reconnect) {
    await channel.prefetch(8)
    const { consumerTag } = await channel.consume(owner + '.in', message => {
      if (!message) return fail()
      if (signal.aborted || paused()) return
      if (message.fields.redelivered) db.metrics?.event('redelivered')
      const start = performance.now()
      const span = traces?.start('receive', 'consumer', message.properties.headers?.traceparent)
      const processDelivery = () => consume(db, { queue: owner + '.in', exchange: message.fields.exchange,
        routingKey: message.fields.routingKey, body: message.content })
      const task = (span ? span.run(processDelivery) : processDelivery())
        .then(outcome => {
          if (outcome === 'quarantined' || outcome === 'processed' || outcome === 'duplicate') db.metrics?.event(outcome)
          if (outcome === 'quarantined') log('consumer', outcome)
          channel.ack(message)
          span?.end(outcome, outcome === 'quarantined')
          retry.reset()
        })
        .catch(() => {
          db.metrics?.event('handler_retry')
          span?.end('retry', true)
          fail()
        })
        .finally(() => {
          db.metrics?.busy('consumer', performance.now() - start)
          pending.delete(task)
        })
      pending.add(task)
    }, { noAck: false })
    return consumerTag
  }

  // Publish and consume use separate connections. A blocked publisher cannot starve intake or expiry.
  async function run(consume?: Consumer) {
    const retry = new Reconnect()
    while (!signal.aborted) {
      let model: ChannelModel | undefined
      let failed = false
      const closed = Promise.withResolvers<void>()
      const wake = () => closed.resolve()
      const fail = () => { failed = true; wake() }
      signal.addEventListener('abort', wake, { once: true })
      try {
        model = await connect({ protocol: 'amqps', hostname: 'broker', port: 5671, vhost: 'shop',
          username: owner, password: credentials.password, heartbeat: 5 },
        { ca: credentials.ca, minVersion: 'TLSv1.2', rejectUnauthorized: true, timeout: 1500 })
        model.on('error', fail).on('close', fail)
        if (!consume) model.on('blocked', fail)
        const channel = await model.createConfirmChannel()
        channel.on('error', fail).on('close', fail)
        await channel.checkExchange(owner + '.out')
        const queue = await channel.checkQueue(owner + '.in')
        if (signal.aborted) break
        if (failed) throw Error('Messaging unavailable')
        if (consume) {
          const tag = await intake(channel, consume, fail, () => failed, retry)
          consuming = true
          db.metrics?.queue(queue.messageCount)
          let sampling = false
          const timer = db.metrics && setInterval(() => {
            if (sampling) return
            sampling = true
            channel.checkQueue(owner + '.in').then(depth => {
              if (!failed && !signal.aborted) db.metrics?.queue(depth.messageCount)
            }).catch(() => db.metrics?.queue()).finally(() => { sampling = false })
          }, 2000).unref()
          await closed.promise
          clearInterval(timer)
          if (!failed) await channel.cancel(tag)
          await Promise.all(pending)
        } else {
          publishing = true
          const send = publisher(channel, owner)
          while (!signal.aborted && !failed) {
            const start = performance.now()
            const result = await relayOne(db, owner, send, traces)
            if (result !== 'idle') {
              db.metrics?.busy('relay', performance.now() - start)
              db.metrics?.event(result)
            }
            if (result === 'nack') throw Error('Publication rejected')
            if (result !== 'confirmed' && result !== 'idle') log('relay', result)
            if (result === 'idle') await pause(100)
            if (!failed) retry.reset()
          }
        }
      } catch {
        fail()
      } finally {
        signal.removeEventListener('abort', wake)
        if (consume) {
          consuming = false
          db.metrics?.queue()
        } else publishing = false
        if (model) await model.close().catch(() => log('broker', 'close_failed'))
      }
      if (signal.aborted) break
      db.metrics?.event(consume ? 'consumer_retry' : 'relay_retry')
      log(consume ? 'consumer' : 'relay', 'retry')
      await pause(retry.next())
    }
  }

  async function timer(sweep: NonNullable<Jobs['sweep']>) {
    while (!signal.aborted) {
      try { await sweep(db) } catch { log('expiry', 'retry') }
      await pause(1000)
    }
  }
  const loops = [run()]
  if (jobs.consume) loops.push(run(jobs.consume))
  if (jobs.sweep) loops.push(timer(jobs.sweep))
  return {
    ready: () => !signal.aborted && publishing && consuming,
    async close() {
      stop.abort()
      await Promise.all(loops)
      await Promise.all(pending)
    },
  }
}
