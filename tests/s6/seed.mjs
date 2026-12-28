import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buy, cancel, get } from '../s5/buyer.mjs'
import { barrier, drained, ready, signal, stock, until } from './support.mjs'

test('capture a paid sale, a refunded sale and a cancellation with an observed hold', async () => {
  await ready()
  await stock('COPY', 3)
  const sale = await buy('COPY')
  const refunded = await buy('COPY')
  for (const order of [sale, refunded]) {
    await until('confirmed sale', async () => (await get(order)).body.status === 'CONFIRMED')
  }
  assert.equal((await cancel(refunded)).status, 202)
  await until('refund and restock', async () => (await get(refunded)).body.status === 'CANCELLED' && await drained())

  signal('pause-payment')
  await barrier('payment-offline')
  const held = await buy('COPY')
  await until('observed hold', async () => (await get(held)).body.status === 'AUTHORIZING' && await drained())
  signal('pause-inventory')
  await barrier('inventory-offline')
  assert.equal((await cancel(held)).status, 202)
  await until('pending compensation', async () => (await get(held)).body.status === 'COMPENSATING' && await drained())
  signal('partial-snapshot')
  await barrier('resume')
  await until('second cancellation', async () => (await get(held)).body.status === 'CANCELLED' && await drained())
})
