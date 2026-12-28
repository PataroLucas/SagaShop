import { start } from '@shop/service-io'
import { checkout } from './checkout.js'
import { shopping } from './shopping.js'

// Only the private S4 fixture starts this entry point. The public proxy has no checkout route.
await start('ordering', (db, read) => ({
  ...shopping(db, read),
  'POST /v1/orders': ({ subject, key, traceId, input }) =>
    checkout(db, subject, key, String(input.body!.quoteId).toLowerCase(), traceId),
}), 3, process.env.S4_AMQP === '1' ? {} : undefined)
