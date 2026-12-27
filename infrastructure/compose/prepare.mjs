import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { routes } from '../../packages/contracts/dist/messages.js'

const name = process.env.LAB ?? 'shop-s1'
if (!/^shop-s1[a-z0-9-]*$/.test(name)) throw Error('Invalid lab name')
const root = '.local/' + name
const secret = () => randomBytes(32).toString('hex')
const save = (path, body, mode = 0o600) => writeFileSync(root + '/' + path, body, { mode, flag: 'wx' })
mkdirSync('.local', { recursive: true, mode: 0o700 })
// Refuse to replace a CA or credentials on a second run.
mkdirSync(root, { mode: 0o700 })
for (const dir of ['db', 'broker', 'ordering', 'checks']) mkdirSync(root + '/' + dir)

function openssl(...args) {
  execFileSync('openssl', args, { cwd: root, stdio: 'ignore' })
}
openssl('req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '90', '-subj', '/CN=Shop Lab',
  '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.crt')
for (const host of ['db', 'broker']) {
  const stem = host + '/server'
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=' + host,
    '-keyout', stem + '.key', '-out', host + '.csr')
  save(host + '.ext', 'subjectAltName=DNS:' + host + '\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n')
  openssl('x509', '-req', '-in', host + '.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key',
    '-CAcreateserial', '-days', '30', '-extfile', host + '.ext', '-out', stem + '.crt')
}
for (const dir of ['ordering', 'checks']) save(dir + '/ca.crt', readFileSync(root + '/ca.crt'))
save('db/admin', secret())
const roles = ['identity', 'catalog', 'ordering', 'inventory', 'payment']
for (const service of roles) {
  const password = secret()
  save('db/' + service, password)
  save('db/' + service + '_migrator', secret())
  save('checks/' + service + '.pg', password)
  if (service === 'ordering') save('ordering/db', password)
}

// Imported definitions are the only broker provisioning path. The broker never needs the CA key.
const users = []
const permissions = []
const exchanges = []
const queues = []
const bindings = []
function account(name, vhost, configure, write, read) {
  const pass = secret()
  save('checks/' + name + '.amqp', pass)
  if (name === 'ordering') save('ordering/broker', pass)
  const salt = randomBytes(4)
  const hash = createHash('sha256').update(salt).update(pass).digest()
  users.push({ name, password_hash: Buffer.concat([salt, hash]).toString('base64'),
    hashing_algorithm: 'rabbit_password_hashing_sha256', tags: [] })
  permissions.push({ user: name, vhost, configure, write, read })
}
const limits = {
  'x-queue-type': 'quorum', 'x-delivery-limit': -1, 'x-max-length': 5000, 'x-overflow': 'reject-publish',
}
for (const name of ['ordering', 'inventory', 'payment']) {
  account(name, 'shop', '^$', '^' + name + '[.]out$', '^' + name + '[.]in$')
  exchanges.push({ name: name + '.out', vhost: 'shop', type: 'direct', durable: true,
    auto_delete: false, internal: false, arguments: {} })
  queues.push({ name: name + '.in', vhost: 'shop', durable: true, auto_delete: false, arguments: limits })
}
for (const [type, [source, destination]] of Object.entries(routes)) {
  bindings.push({ vhost: 'shop', source: source + '.out', destination, destination_type: 'queue',
    routing_key: type + '.v1', arguments: {} })
}
account('fixture', 'checks', '^fixture[.]', '^fixture[.]', '^fixture[.]')
save('broker/definitions.json', JSON.stringify({
  users, permissions, exchanges, queues, bindings, vhosts: [{ name: 'shop' }, { name: 'checks' }],
}))
