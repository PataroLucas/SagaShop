import { start } from '@shop/service-io'
import { handle, sweep } from './reservations.js'
import { adjust, availability, stock, type Change } from './stock.js'

const messaging = process.env.S4_AMQP === '1'
await start('inventory', (db, read) => ({
  'POST /internal/v1/availability': ({ input }) =>
    availability(db, input.body!.items as { sku: string, qty: number }[]),
  'GET /v1/admin/stock/{sku}': ({ input }) => stock(db, input.params.sku!),
  'POST /v1/admin/stock/{sku}/adjustments': ({ input, subject, key, traceId }) =>
    adjust(db, read, subject, input.params.sku!, key,
      input.body as Change, traceId),
}), messaging ? 3 : 2, messaging ? { consume: handle, sweep } : undefined)
