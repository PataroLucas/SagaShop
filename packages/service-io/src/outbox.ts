import { randomUUID } from 'node:crypto'
import { decode, routes, type Envelope } from '@shop/contracts'
import { activeSpan } from './traces.js'
import type { Connection } from './database.js'

export const schemas = { ordering: 'ordering', inventory: 'inventory', payment: 'payment' } as const
export type Owner = keyof typeof schemas
type Intent = Pick<Envelope, 'orderId' | 'opId' | 'causationId' | 'type' | 'payload'>

export async function enqueue(client: Connection, owner: Owner, intent: Intent, at: Date) {
  const messageId = randomUUID()
  const route = intent.type + '.v1'
  const envelope: Envelope = {
    ...intent, messageId, schemaVersion: 1, producer: owner, correlationId: intent.orderId, occurredAt: at.toISOString(),
  }
  // Persist the exact bytes. Subsequent publication attempts cannot change the message.
  const body = JSON.stringify(envelope)
  if (!decode({ body: Buffer.from(body), exchange: owner + '.out', routingKey: route, queue: routes[intent.type][1] })) {
    throw Error('Invalid outbox intent')
  }
  const table = schemas[owner] + '.outbox'
  const span = activeSpan()
  span?.order(intent.orderId)
  await client.query(`INSERT INTO ${table} (message_id, op_id, route, envelope${span ? ', traceparent' : ''})
    VALUES ($1, $2, $3, $4${span ? ', $5' : ''})`,
  [messageId, intent.opId, route, body, ...(span ? [span.header] : [])])
}
