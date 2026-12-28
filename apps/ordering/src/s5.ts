import { start } from '@shop/service-io'
import { orders } from './orders.js'
import { handle } from './results.js'
import { sweep } from './timers.js'

await start('ordering', orders, 4, { consume: handle, sweep })
