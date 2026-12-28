// Loaded only by the isolated Compose override. No service image or public
// endpoint has a switch to terminate a process or change delivery behavior.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, renameSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire('/work/packages/service-io/package.json')
const { Client } = require('pg')
const amqp = require('amqplib')
const record = event => appendFileSync('/events/receipts', JSON.stringify(event) + '\n')
function consumeMarker(name, result) {
  const path = '/events/arm-' + name
  if (!existsSync(path)) return false
  renameSync(path, '/events/' + result)
  return true
}
function cut(name) {
  if (consumeMarker(name, 'killed-' + name)) process.kill(process.pid, 'SIGKILL')
}

// Intercept the public driver call after the domain writes. Preserve the
// callback overload used by the pool and the exact production SQL.
const touched = new WeakSet()
const query = Client.prototype.query
Client.prototype.query = function (text, ...args) {
  if (typeof text === 'string' && text.includes('INSERT INTO payment.outbox')) touched.add(this)
  if (text === 'ROLLBACK') touched.delete(this)
  if (text === 'COMMIT' && touched.delete(this)) {
    cut('before-commit')
    return query.call(this, text, ...args).then(result => {
      if (consumeMarker('ambiguous', 'lost-response')) throw Error('Injected lost commit response')
      return result
    })
  }
  return query.call(this, text, ...args)
}

const connect = amqp.connect
amqp.connect = async (...args) => {
  const connection = await connect(...args)
  const create = connection.createConfirmChannel.bind(connection)
  connection.createConfirmChannel = async () => {
    const channel = await create()
    const consume = channel.consume.bind(channel)
    channel.consume = (queue, callback, options) => consume(queue, message => {
      if (message) record({ kind: 'received', id: message.properties.messageId, redelivered: message.fields.redelivered })
      callback(message)
    }, options)
    const ack = channel.ack.bind(channel)
    channel.ack = message => {
      cut('before-ack')
      ack(message)
      cut('during-ack')
      record({ kind: 'acked', id: message.properties.messageId })
    }
    const publish = channel.publish.bind(channel)
    channel.publish = (exchange, route, bytes, options, callback) =>
      publish(exchange, route, bytes, options, (error, result) => {
        if (error?.message === 'message nacked') record({ kind: 'nack', id: options.messageId })
        if (!error) {
          record({ kind: 'published', id: options.messageId, digest: createHash('sha256').update(bytes).digest('hex') })
          cut('after-confirm')
          if (consumeMarker('drop-confirm', 'dropped-confirm')) return
        }
        callback(error, result)
      })
    return channel
  }
  return connection
}
