// Runs before Ordering starts so all eight role connections belong to this test.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { orderingDatabase } from '../dist/database.js'

const failure = () => assert.fail('Unexpected idle or active connection error')
const db = orderingDatabase(readFileSync('/run/shop/ca.crt'), readFileSync('/run/shop/ordering.pg', 'utf8'), failure)
const groups = ['http', 'http', 'lookup', 'handler', 'handler', 'timer', 'relay']
const hold = Promise.withResolvers()
const releaseLookup = Promise.withResolvers()
const acquired = Promise.withResolvers()
const backends = new Set()
const waits = []
const deadline = setTimeout(() => assert.fail('Admission test stalled'), 10_000)
const work = groups.map((group, index) => {
  const started = performance.now()
  return db.run(group, async client => {
    waits[index] = Math.round(performance.now() - started)
    const { rows } = await client.query('SELECT pg_backend_pid() AS pid')
    backends.add(rows[0].pid)
    if (backends.size === 7) acquired.resolve()
    await (group === 'lookup' ? releaseLookup : hold).promise
  })
})

async function checkCancellation() {
  const served = []
  const run = (group, label) => db.run(group, async client => {
    await client.query('SELECT 1')
    served.push(label)
  })
  const lookups = Array.from({ length: 15 }, (_, i) => run('lookup', i))
  const overflow = assert.rejects(run('lookup', 15), /capacity/)
  const cancel = run('cancel', 'cancel')
  // Only the shared permit becomes available. Six other connections stay occupied.
  releaseLookup.resolve()
  await Promise.all([cancel, overflow, ...lookups])
  assert.deepEqual(served, ['cancel', ...lookups.keys()])
  console.log('PASS cancellation ran first and all 15 queued lookups completed in order')
}

try {
  await Promise.race([acquired.promise, Promise.all(work)])
  assert.equal(backends.size, 7)
  const start = performance.now()
  assert.equal(await db.ready(), true)
  const probeMs = Math.round(performance.now() - start)
  await Promise.all(['http', 'lookup', 'cancel', 'handler', 'relay', 'timer'].map(group =>
    assert.rejects(db.run(group, async () => assert.fail('Borrowed another class permit')), /capacity/)))
  assert.equal(await db.ready(), true)
  console.log('PASS reserved eighth connection under saturation', { groups, waitMs: waits, probeMs })
  await checkCancellation()
} finally {
  releaseLookup.resolve()
  hold.resolve()
  try {
    await Promise.all(work)
  } finally {
    await db.close()
    clearTimeout(deadline)
  }
}
