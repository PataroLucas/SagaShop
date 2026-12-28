import type { Connection } from '@shop/service-io'

export type State = 'PENDING' | 'HELD' | 'COMMITTED' | 'REJECTED' | 'UNDONE' | 'EXPIRED'
export type Guard = { state: State, order_id: string, line_digest: string, reserve_op: string | null }
export type Decision = { at: Date, expired: boolean }
export type Effect = 'HOLD' | 'COMMIT' | 'RELEASE' | 'RESTOCK'

// All paths own the reservation first. No decision clock may be read ahead of these locks.
export async function lockStock(client: Connection, orderId: string) {
  const { rows } = await client.query<{ enough: boolean }>(`
    SELECT s.on_hand - s.reserved >= l.qty AS enough
    FROM inventory.reservation_lines l JOIN inventory.stock s ON s.sku = l.sku
    WHERE l.order_id = $1 ORDER BY s.sku FOR UPDATE OF s`, [orderId])
  return rows
}

export async function decision(client: Connection, orderId: string) {
  const { rows: [row] } = await client.query<Decision>(`
    WITH instant AS (SELECT clock_timestamp() AS at)
    SELECT date_trunc('milliseconds', at) AS at, at >= held_until AS expired
    FROM inventory.reservations, instant WHERE order_id = $1`, [orderId])
  if (!row) throw Error('Missing reservation')
  return row
}

const deltas = { HOLD: [0, 1], COMMIT: [-1, -1], RELEASE: [0, -1], RESTOCK: [1, 0] } as const
export async function move(client: Connection, orderId: string, effect: Effect, at: Date) {
  const [onHand, reserved] = deltas[effect]
  const result = await client.query(`
    WITH changed AS (
      UPDATE inventory.stock s SET on_hand = on_hand + l.qty * $2::int,
        reserved = reserved + l.qty * $3::int, version = version + 1
      FROM inventory.reservation_lines l WHERE l.order_id = $1 AND l.sku = s.sku
      RETURNING s.sku, l.qty
    ), audit AS (
      INSERT INTO inventory.movements (order_id, sku, effect, on_hand_delta, reserved_delta, at)
      SELECT $1, sku, $4, qty * $2::int, qty * $3::int, $5 FROM changed RETURNING 1
    )
    SELECT 1 WHERE (SELECT count(*) FROM audit) > 0 AND (SELECT count(*) FROM audit) =
      (SELECT count(*) FROM inventory.reservation_lines WHERE order_id = $1)`,
  [orderId, onHand, reserved, effect, at])
  if (!result.rowCount) throw Error('Incomplete stock movement')
}

export async function transition(client: Connection, orderId: string, state: Exclude<State, 'PENDING'>,
  at: Date, reserveOp: string | null = null) {
  await client.query(`
    UPDATE inventory.reservations SET state = $2, updated_at = $3, version = version + 1,
      reserve_op = COALESCE(reserve_op, $4),
      held_until = CASE WHEN $2 = 'HELD' THEN $3::timestamptz + interval '60 seconds' ELSE held_until END
    WHERE order_id = $1`, [orderId, state, at, reserveOp])
}
