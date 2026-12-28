import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { ordering } from './support.mjs'

const { connect } = createRequire(new URL('../../apps/ordering/package.json', import.meta.url))('amqplib')
const file = name => readFileSync('/run/shop/' + name)
export async function publisher() {
  return connect({ protocol: 'amqps', hostname: 'broker', port: 5671, vhost: 'shop', username: 'ordering',
    password: file('ordering.amqp').toString().trim() }, { ca: file('broker-ca.crt'), rejectUnauthorized: true, timeout: 1500 })
}
export function events() {
  return readFileSync('/events/receipts', 'utf8').trim().split('\n').map(line => JSON.parse(line))
}
export async function receipt(order) {
  const { rows: [row] } = await ordering.query(`SELECT message_id, envelope FROM ordering.outbox
    WHERE route='AuthorizePayment.v1' AND envelope::jsonb->>'orderId'=$1`, [order.id])
  return row
}
