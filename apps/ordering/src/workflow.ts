import { createHash, randomUUID } from 'node:crypto'
import { enqueue, type Connection } from '@shop/service-io'

type Target = 'FAILED' | 'CANCELLED'
type State = 'RESERVING' | 'AUTHORIZING' | 'COMMITTING' | 'CONFIRMED' | 'COMPENSATING' | Target
type Cause = 'STOCK_REJECTED' | 'STOCK_EXPIRED' | 'STOCK_COMMIT_REJECTED' | 'PAYMENT_DECLINED' | 'DEADLINE' | 'BUYER_CANCELLED'
type Order = { id: string, total_cents: string, state: State, reason: Cause | null, version: string }
type Saga = {
  reserve_op: string, charge_op: string | null, commit_op: string | null, undo_op: string | null, reverse_op: string | null
  target: Target | null, stock_safe: boolean, payment_safe: boolean, review_required: boolean
  undo_reissues: number, reverse_reissues: number, escalation_at: Date | null
}
type Clock = { at: string, expired: boolean, due: boolean, escalate: boolean }
export type Workflow = Order & Saga & Clock & { lineDigest: string, causeId: string }
export const forward = (w: Workflow) => w.state === 'RESERVING' || w.state === 'AUTHORIZING' || w.state === 'COMMITTING'

export function lineDigest(lines: Array<{ sku: string, qty: number }>) {
  return createHash('sha256').update(JSON.stringify(lines.map(({ sku, qty }) => [sku, qty]))).digest('hex')
}

// HTTP, deliveries and timers share this lock order. Compare deadlines at full PostgreSQL
// precision in a new statement after both locks, never at transaction start.
export async function lock(client: Connection, id: string, causeId: string,
  options: { subject?: string, skipBusy?: boolean } = {}): Promise<Workflow | undefined> {
  const { rows: [order] } = await client.query<Order>(`
    SELECT id, total_cents, state, reason, version FROM ordering.orders
    WHERE id = $1 AND ($2::uuid IS NULL OR subject = $2) FOR UPDATE ${options.skipBusy ? 'SKIP LOCKED' : ''}`, [id, options.subject ?? null])
  if (!order) return
  const { rows: [saga] } = await client.query<Saga>(`
    SELECT reserve_op, charge_op, commit_op, undo_op, reverse_op, target, stock_safe, payment_safe,
      review_required, undo_reissues, reverse_reissues, escalation_at
    FROM ordering.sagas WHERE order_id = $1 FOR UPDATE`, [id])
  const { rows: [clock] } = await client.query<Clock & { lines: Array<{ sku: string, qty: number }> }>(`
    WITH sample AS (SELECT clock_timestamp() AS at)
    SELECT at::text, at >= deadline AS expired, COALESCE(at >= next_check_at, false) AS due,
      COALESCE(at >= compensation_started_at + interval '90 seconds', false) AS escalate,
      (SELECT jsonb_agg(jsonb_build_object('sku',sku,'qty',qty) ORDER BY sku)
       FROM ordering.order_lines WHERE order_id = $1) AS lines
    FROM ordering.sagas, sample WHERE order_id = $1`, [id])
  if (!saga || !clock?.lines) throw Error('Incomplete order')
  return { ...order, ...saga, ...clock, causeId, lineDigest: lineDigest(clock.lines) }
}

export async function transition(client: Connection, w: Workflow, state: State, reason = w.reason) {
  const { rows: [order] } = await client.query<{ version: string }>(`
    UPDATE ordering.orders SET state=$2, reason=$3, updated_at=$4, version=version+1
    WHERE id=$1 AND version=$5 RETURNING version`, [w.id, state, reason, w.at, w.version])
  if (!order) throw Error('Order version changed')
  await client.query(`INSERT INTO ordering.transitions (order_id, version, state, reason, cause_id, at)
    VALUES ($1,$2,$3,$4,$5,$6)`, [w.id, order.version, state, reason, w.causeId, w.at])
  w.version = order.version
  w.state = state
  if (state === 'CONFIRMED' || state === 'FAILED' || state === 'CANCELLED') {
    await client.query('UPDATE ordering.sagas SET next_check_at=NULL WHERE order_id=$1', [w.id])
  }
}

export async function notice(client: Connection, w: Workflow,
  kind: 'ORDER_CONFIRMED' | 'PAYMENT_CONFIRMED' | 'ORDER_CANCELLED' | 'REFUNDED') {
  await client.query(`INSERT INTO ordering.notices (order_id, order_version, kind, created_at)
    VALUES ($1,$2,$3,$4)`, [w.id, w.version, kind, w.at])
}

export function send(client: Connection, w: Workflow,
  type: 'AuthorizePayment' | 'CommitStock' | 'UndoStock' | 'ReversePayment', opId: string) {
  const payload = type === 'AuthorizePayment' || type === 'ReversePayment'
    ? { amountCents: Number(w.total_cents), currency: 'BRL' }
    : { lineDigest: w.lineDigest, ...(type === 'CommitStock' && { reserveOpId: w.reserve_op }) }
  return enqueue(client, 'ordering', { orderId: w.id, opId, type, causationId: w.causeId, payload }, new Date(w.at))
}

export async function compensate(client: Connection, w: Workflow, reason: Cause) {
  const undo = randomUUID()
  const reverse = randomUUID()
  const target = reason === 'BUYER_CANCELLED' ? 'CANCELLED' : 'FAILED'
  await transition(client, w, 'COMPENSATING', reason)
  const updated = await client.query(`UPDATE ordering.sagas SET target=$2, undo_op=$3, reverse_op=$4,
    compensation_started_at=$5, next_check_at=$5::timestamptz + interval '15 seconds'
    WHERE order_id=$1 AND target IS NULL`, [w.id, target, undo, reverse, w.at])
  if (!updated.rowCount) throw Error('Compensation already started')
  await send(client, w, 'UndoStock', undo)
  await send(client, w, 'ReversePayment', reverse)
}
