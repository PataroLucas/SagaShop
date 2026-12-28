import { serve, upstream } from '@shop/runtime'
import { sourceLimit } from './limits.js'

const identity = upstream('identity', 2000)
const catalog = upstream('catalog', 2000)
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
  },
  close() {
    identity.close()
    catalog.close()
  },
})
