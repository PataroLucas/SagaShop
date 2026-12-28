import { readFileSync } from 'node:fs'
import { database, serve, upstream } from '@shop/runtime'
import { reads } from './reads.js'
import { staff } from './staff.js'

const key = readFileSync('/run/shop/cursor', 'utf8').trim()
if (!/^[0-9a-f]{64}$/.test(key)) throw Error('Invalid cursor key')
const db = database('catalog', `
  has_table_privilege('store.products', 'SELECT') AND has_table_privilege('store.categories', 'SELECT')
  AND has_column_privilege('store.products', 'sku', 'INSERT')
  AND has_column_privilege('store.categories', 'slug', 'UPDATE')
  AND has_column_privilege('store.audit', 'actor', 'INSERT')`)
const identity = upstream('identity', 250)
const { browse, product, prices } = reads(db, Buffer.from(key, 'hex'))
const protectedRoute = staff(db, identity, product)
serve({
  name: 'catalog', ready: db.ready,
  routes: {
    'GET /v1/categories': browse,
    'GET /v1/products': browse,
    'GET /v1/products/{sku}': product,
    'GET /v1/admin/products/{sku}': protectedRoute,
    'PUT /v1/categories/{id}': protectedRoute,
    'PUT /v1/admin/products/{sku}': protectedRoute,
    'POST /internal/v1/prices': prices,
    'GET /internal/v1/products/{sku}': product,
  },
  async close() {
    identity.close()
    await db.close()
  },
})
