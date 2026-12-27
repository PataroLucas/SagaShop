import { createHash } from 'node:crypto'
import { amount, array, currency, id, instant, oneOf, quantity, record, sku, validator } from './schema.js'

const stock = ['ordering', 'inventory.in'] as const
const charge = ['ordering', 'payment.in'] as const
const fromStock = ['inventory', 'ordering.in'] as const
const fromPayment = ['payment', 'ordering.in'] as const

export const routes = {
  ReserveStock: stock, StockReserved: fromStock, StockRejected: fromStock, StockExpired: fromStock,
  AuthorizePayment: charge, PaymentApproved: fromPayment, PaymentDeclined: fromPayment,
  CommitStock: stock, StockCommitted: fromStock, StockCommitRejected: fromStock,
  UndoStock: stock, StockUndone: fromStock, ReversePayment: charge, PaymentReversed: fromPayment,
} as const
export type MessageType = keyof typeof routes

const line = { lineDigest: { type: 'string', pattern: '^[0-9a-f]{64}$' } }
const money = { amountCents: amount, currency }
const commit = record({ ...line, reserveOpId: id })
const undoEffects = {
  HELD: 'RELEASED', COMMITTED: 'RESTOCKED', EXPIRED: 'NONE',
  REJECTED: 'NONE', ABSENT: 'NONE', UNDONE: 'NONE',
} as const
const payloads = {
  ReserveStock: record({ ...line, lines: array(record({ sku, qty: quantity })) }),
  StockReserved: record({ ...line, heldUntil: instant }),
  StockRejected: record({ ...line, reason: oneOf('SHORTAGE', 'FENCED') }),
  StockExpired: record({ ...line, expiredAt: instant }),
  CommitStock: commit,
  StockCommitted: commit,
  StockCommitRejected: record({ ...line, reason: oneOf('EXPIRED', 'ABSENT', 'FENCED') }),
  UndoStock: record(line),
  StockUndone: record({
    ...line, effect: oneOf('RELEASED', 'RESTOCKED', 'NONE'), priorState: oneOf(...Object.keys(undoEffects)),
  }, ['priorState']),
  AuthorizePayment: record(money),
  PaymentApproved: record({ ...money, decisionId: id }),
  PaymentDeclined: record({ ...money, reason: oneOf('DECLINED', 'FENCED') }),
  ReversePayment: record(money),
  PaymentReversed: record({ ...money, effect: oneOf('REFUNDED', 'NONE') }),
} satisfies Record<MessageType, object>

export function messageSchema(type: MessageType) {
  return record({
    messageId: id, schemaVersion: { const: 1 }, type: { const: type },
    producer: { const: routes[type][0] }, orderId: id, correlationId: id, opId: id,
    causationId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' },
    occurredAt: instant, payload: payloads[type],
  })
}

export interface Envelope {
  messageId: string
  schemaVersion: 1
  type: MessageType
  producer: (typeof routes)[MessageType][0]
  orderId: string
  opId: string
  occurredAt: string
  causationId: string
  correlationId: string
  payload: Record<string, unknown>
}
export interface Delivery {
  body: Uint8Array
  exchange: string
  routingKey: string
  queue: string
}

const ajv = validator(true)
const readers = new Map((Object.keys(routes) as MessageType[]).map(type => [
  type + '.v1', { type, valid: ajv.compile<Envelope>(messageSchema(type)) },
]))
const decoder = new TextDecoder('utf-8', { fatal: true })

function consistent({ type, payload }: Envelope) {
  if (type === 'StockUndone' && Object.hasOwn(payload, 'priorState')) {
    return undoEffects[payload.priorState as keyof typeof undoEffects] === payload.effect
  }
  if (type !== 'ReserveStock') return true
  // AJV already checked the shape and alphabet. Byte order and uniqueness are semantic constraints.
  const lines = payload.lines as Array<{ sku: string, qty: number }>
  const pairs = lines.map(item => [item.sku, item.qty])
  let last = ''
  for (const item of lines) {
    if (item.sku <= last) return false
    last = item.sku
  }
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex') === payload.lineDigest
}

/** Check transport metadata independently of the untrusted producer field.
 * Issued operation and order facts remain the responsibility of the receiver.
 */
export function decode({ body, exchange, routingKey, queue }: Delivery): Envelope | null {
  const reader = readers.get(routingKey)
  if (!reader || body.byteLength > 32768) return null
  const [producer, target] = routes[reader.type]
  if (exchange !== producer + '.out' || queue !== target) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(body))
  } catch {
    return null
  }
  if (!reader.valid(parsed) || parsed.orderId !== parsed.correlationId || !consistent(parsed)) return null
  return parsed
}
