import { json, type Setup } from '@shop/service-io'
import { cart, edit } from './cart.js'
import { minuteLimit } from './limits.js'
import { issueQuote } from './quotes.js'

const admitQuote = minuteLimit(30)
const admitEdit = minuteLimit(60)

export const shopping: Setup = (db, read) => ({
  'POST /v1/quotes': async ({ subject, input }) => {
    admitQuote(subject)
    return json(201, await issueQuote(db, read, subject, Number(input.body!.cartVersion)))
  },
  'GET /v1/cart': async ({ subject }) =>
    json(200, await db.run('http', client => cart(client, subject))),
  'PUT /v1/cart/items/{sku}': async ({ subject, input }) => {
    admitEdit(subject)
    const { qty, expectedVersion } = input.body!
    return json(200, await edit(db, subject, input.params.sku!, Number(expectedVersion), Number(qty)))
  },
  'DELETE /v1/cart/items/{sku}': async ({ subject, input }) => {
    admitEdit(subject)
    return json(200, await edit(db, subject, input.params.sku!, Number(input.query.expectedVersion)))
  },
})
