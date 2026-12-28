import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relayOne } from '../../packages/service-io/dist/relay.js'
import { observer } from '../s3/support.mjs'
import { runtime } from './runtime.mjs'

const db = observer('ordering')
const ordering = runtime('ordering')
const relay = publish => relayOne(ordering, 'ordering', publish)

test('reclaim uses identical bytes, rejects stale confirms and never charges outages as returns', async () => {
  // Isolate one valid row from the preceding checkout scenarios.
  const { rows: [intent] } = await db.query(`SELECT message_id, envelope FROM ordering.outbox
    WHERE retired_at IS NULL ORDER BY created_at LIMIT 1`)
  await db.query('UPDATE ordering.outbox SET sent_at=clock_timestamp() WHERE message_id<>$1 AND retired_at IS NULL', [intent.message_id])
  const change = statement => db.query('UPDATE ordering.outbox SET ' + statement + ' WHERE message_id=$1', [intent.message_id])
  await assert.rejects(relay(async () => { throw Error('confirm lost') }), /confirm lost/)
  assert.equal(await relay(async () => assert.fail('lease still active')), 'idle')
  await change("lease_until=clock_timestamp()-interval '1 second'")
  assert.equal(await relay(async row => {
    assert.equal(row.envelope, intent.envelope)
    await change('lease_token=gen_random_uuid()')
    return 'confirmed'
  }), 'stale')
  for (let i = 0; i < 11; i++) {
    await change("due_at=clock_timestamp(), lease_token=NULL, lease_until=NULL")
    assert.equal(await relay(async () => 'nack'), 'nack')
  }
  const { rows: [unsent] } = await db.query('SELECT sent_at, attempts, parked_at FROM ordering.outbox WHERE message_id=$1', [intent.message_id])
  assert.deepEqual(unsent, { sent_at: null, attempts: 0, parked_at: null })
  await change('due_at=clock_timestamp()')
  assert.equal(await relay(async () => {
    await change('retired_at=clock_timestamp()')
    return 'confirmed'
  }), 'stale')
  assert.equal(await relay(async () => assert.fail('retired row')), 'idle')
})
