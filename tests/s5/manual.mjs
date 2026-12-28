// The fixture drives each delivery independently of the HTTP service.
import { start } from '../../packages/service-io/dist/index.js'
import { orders } from '../../apps/ordering/dist/orders.js'

await start('ordering', orders, 4)
