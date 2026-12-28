import { randomUUID } from 'node:crypto'
import { type Connection, type Database } from '@shop/service-io'
import { compensate, forward, lock, send, type Workflow } from './workflow.js'

async function retry(client: Connection, w: Workflow, type: 'UndoStock' | 'ReversePayment',
  opId: string, count: number) {
  // A received but inconclusive legacy reply is an escalation case, never a retry.
  const { rows: [attempt] } = await client.query<{ answered: boolean, eligible: boolean }>(`
    SELECT EXISTS (SELECT FROM ordering.observations WHERE order_id=$1 AND op_id=$2) AS answered,
      (SELECT sent_at <= $3::timestamptz - interval '15 seconds' FROM ordering.outbox
       WHERE op_id=$2 AND retired_at IS NULL ORDER BY sent_at DESC NULLS FIRST LIMIT 1) AS eligible`,
  [w.id, opId, w.at])
  if (!attempt || attempt.answered || count >= 5) return { count, pending: false }
  // DESC NULLS FIRST includes parked and leased attempts. Never reissue while any are unsent.
  if (attempt.eligible) {
    await send(client, w, type, opId)
    count++
  }
  return { count, pending: count < 5 }
}

async function check(client: Connection, id: string) {
  const w = await lock(client, id, randomUUID(), { skipBusy: true })
  if (!w?.due) return
  if (forward(w) && w.expired) {
    await compensate(client, w, 'DEADLINE')
    return 'deadline'
  }
  if (w.state !== 'COMPENSATING' || !w.undo_op || !w.reverse_op) return
  const undo = await retry(client, w, 'UndoStock', w.undo_op, w.undo_reissues)
  const reverse = await retry(client, w, 'ReversePayment', w.reverse_op, w.reverse_reissues)
  const escalate = w.escalate && !w.escalation_at
  await client.query(`UPDATE ordering.sagas SET undo_reissues=$2, reverse_reissues=$3,
    escalation_at=CASE WHEN $4 THEN $5::timestamptz ELSE escalation_at END,
    next_check_at=least(
      CASE WHEN $6 THEN $5::timestamptz + interval '15 seconds' END,
      CASE WHEN NOT $4 AND escalation_at IS NULL THEN compensation_started_at + interval '90 seconds' END)
    WHERE order_id=$1`, [w.id, undo.count, reverse.count, escalate, w.at, undo.pending || reverse.pending])
  return escalate ? 'escalated' : 'checked'
}

export async function sweep(db: Database) {
  const { rows } = await db.run('timer', client => client.query<{ order_id: string }>(`
    SELECT order_id FROM ordering.sagas WHERE next_check_at <= statement_timestamp()
    ORDER BY next_check_at, order_id LIMIT 32`))
  let count = 0
  for (const { order_id } of rows) {
    const outcome = await db.transaction(client => check(client, order_id), 'timer')
    if (outcome) count++
    if (outcome === 'escalated') {
      process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level: 'warn', service: 'ordering',
        operation: 'compensation', outcome, orderId: order_id }) + '\n')
    }
  }
  return count
}
