import { serve, upstream } from '@shop/runtime'
import { sourceLimit } from './limits.js'

const identity = upstream('identity', 2000)
const catalog = upstream('catalog', 2000)
const inventory = upstream('inventory', 2000)
const ordering = upstream('ordering', 2000)
serve({
  name: 'proxy', limit: sourceLimit(4096),
  routes: {
    'POST /v1/users': identity.call,
    'POST /v1/sessions': identity.call,
    'GET /v1/sessions/current': identity.call,
    'DELETE /v1/sessions/current': identity.call,
    'GET /v1/categories': catalog.call,
    'PUT /v1/categories/{id}': catalog.call,
    'GET /v1/products': catalog.call,
    'GET /v1/products/{sku}': catalog.call,
    'GET /v1/admin/products/{sku}': catalog.call,
    'PUT /v1/admin/products/{sku}': catalog.call,
    'GET /v1/admin/stock/{sku}': inventory.call,
    'POST /v1/admin/stock/{sku}/adjustments': inventory.call,
    'GET /v1/cart': ordering.call,
    'PUT /v1/cart/items/{sku}': ordering.call,
    'DELETE /v1/cart/items/{sku}': ordering.call,
    'POST /v1/quotes': ordering.call,
  },
  close() {
    identity.close()
    catalog.close()
    inventory.close()
    ordering.close()
  },
})
