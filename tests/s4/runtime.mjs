import { readFileSync } from 'node:fs'
import { after } from 'node:test'
import { Database } from '../../packages/service-io/dist/index.js'

export function runtime(owner) {
  const db = new Database(owner, readFileSync('/run/shop/ca.crt'),
    readFileSync('/run/shop/' + owner + '.runtime', 'utf8').trim(), () => {})
  after(() => db.close())
  return db
}
