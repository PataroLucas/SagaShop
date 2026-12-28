import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { connect } from 'node:net'
import pg from 'pg'
import { checkBroker, fixtures } from './broker.mjs'

const secret = name => readFileSync('/run/shop/' + name, 'utf8')
const tls = { ca: secret('ca.crt'), rejectUnauthorized: true, minVersion: 'TLSv1.2' }
const services = ['identity', 'catalog', 'ordering', 'inventory', 'payment']

function clientFor(user, database, ssl) {
  return new pg.Client({
    host: 'db', user, database, password: secret(user + '.pg'), ssl,
    connectionTimeoutMillis: 4000, query_timeout: 4000,
  })
}

async function denied(user, database, ssl, code) {
  const client = clientFor(user, database, ssl)
  try {
    // A later query failure must not hide a successful cross-database login.
    await assert.rejects(client.connect(), { code })
  } finally {
    await client.end()
  }
}

async function ownedDatabase(user) {
  const client = clientFor(user, user, tls)
  try {
    await client.connect()
    const { rows } = await client.query(`
      SELECT current_user AS role, current_database() AS db, version, applied_at::text AS stamp,
        (SELECT version FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS tls
      FROM foundation.migrations`)
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.role, user)
    assert.equal(row.db, user)
    assert.equal(row.version, 1)
    assert.match(row.tls, /^TLSv1\.[23]$/)
    const { rows: roles } = await client.query(`
      SELECT rolconnlimit, rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
        OR pg_has_role(current_user, $1::name, 'MEMBER') AS elevated
      FROM pg_roles WHERE rolname = current_user`, [user + '_migrator'])
    assert.deepEqual(roles, [{ rolconnlimit: 8, elevated: false }])
    for (const sql of [
      'CREATE TABLE foundation.denied (id integer)',
      'CREATE TABLE public.denied (id integer)',
      'CREATE TEMP TABLE denied (id integer)',
      'UPDATE foundation.migrations SET version = version WHERE false',
    ]) {
      await client.query('BEGIN')
      try {
        await assert.rejects(client.query(sql), { code: '42501' })
      } finally {
        await client.query('ROLLBACK')
      }
    }
    return row.stamp
  } finally {
    await client.end()
  }
}

async function checkDatabases() {
  const stamps = []
  for (const user of services) {
    stamps.push(await ownedDatabase(user))
    for (const db of [...services, 'postgres', 'template1']) {
      if (db !== user) await denied(user, db, tls, '42501')
    }
  }
  await denied('ordering', 'ordering', false, '28000')
  await denied('ordering', 'ordering', { ...tls, ca: [] }, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')
  console.log('PASS PostgreSQL TLS, 5 runtime roles, 30 forbidden connections, DDL and migration write denials')
  return stamps
}

async function checkListeners() {
  for (const port of [5672, 15672, 15692]) {
    const socket = connect({ host: 'broker', port })
    try {
      await assert.rejects(once(socket, 'connect', { signal: AbortSignal.timeout(4000) }),
        { code: 'ECONNREFUSED' }, 'Unexpected broker listener on ' + port)
    } finally {
      socket.destroy()
    }
  }
  console.log('PASS plaintext AMQP, management and metrics unreachable on the messaging network')
}

setTimeout(() => assert.fail('F2 protocol checks exceeded 90 s'), 90_000).unref()
const stamps = await checkDatabases()
await checkListeners()
await checkBroker(tls)
await fixtures(tls, stamps, ...process.argv.slice(2))
