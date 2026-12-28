import { start } from '@shop/service-io'
import { shopping } from './shopping.js'

await start('ordering', shopping)
