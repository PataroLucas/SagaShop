import { readFileSync } from 'node:fs'
import type { Setup } from '@shop/service-io'
import { cancel, checkout } from './checkout.js'
import { detail, history } from './history.js'
import { shopping } from './shopping.js'

const key = readFileSync('/run/shop/cursor')
if (key.length !== 32) throw Error('Invalid cursor key')

export const orders: Setup = (db, read) => ({
  ...shopping(db, read),
  'POST /v1/orders': ({ subject, key, traceId, input }) =>
    checkout(db, subject, key, String(input.body!.quoteId).toLowerCase(), traceId),
  'POST /v1/orders/{id}/cancel': ({ subject, key, input, traceId }) =>
    cancel(db, subject, key, input.params.id!, traceId),
  'GET /v1/orders/{id}': ({ subject, input }) => detail(db, subject, input.params.id!),
  'GET /v1/orders': ({ subject, input }) => history(db, key, subject, 'orders', input.query),
  'GET /v1/notifications': ({ subject, input }) => history(db, key, subject, 'notifications', input.query),
})
