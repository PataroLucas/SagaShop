import { start } from '@shop/service-io'
import { handle } from './payment.js'

await start('payment', () => ({}), 2, { consume: handle })
