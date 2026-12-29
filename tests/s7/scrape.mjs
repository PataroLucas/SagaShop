import { readFileSync } from 'node:fs'
import { request } from 'node:https'

const file = name => readFileSync('/run/shop/' + name)
export function scrape(host, caller = 'prometheus') {
  return new Promise((resolve, reject) => {
    const req = request({ host, port: 9464, path: '/metrics', signal: AbortSignal.timeout(2000),
      ca: file('ca.crt'), cert: file(caller + '.crt'), key: file(caller + '.key') }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk })
      res.on('error', reject)
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}
