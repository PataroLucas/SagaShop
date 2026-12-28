import { Failure, type Connection, type Database } from '@shop/service-io'

export type Item = { sku: string, qty: number }
type Snapshot = { version: string, items: Item[] }

// The parent and lines share one statement snapshot, including during an edit.
export async function cart(client: Connection, subject: string) {
  const { rows: [row] } = await client.query<Snapshot>(`
    SELECT c.version, COALESCE((
      SELECT json_agg(json_build_object('sku', sku, 'qty', qty) ORDER BY sku)
      FROM ordering.cart_lines WHERE cart_id = c.id
    ), '[]') AS items
    FROM ordering.carts AS c WHERE c.subject = $1`, [subject])
  return { version: Number(row?.version ?? 0), items: row?.items ?? [] }
}

export async function lockCart(client: Connection, subject: string, expectedVersion: number) {
  const { rows: [row] } = await client.query<{ id: string, version: string }>(
    'SELECT id, version FROM ordering.carts WHERE subject = $1 FOR UPDATE', [subject])
  if (Number(row?.version ?? 0) !== expectedVersion) throw new Failure('version_conflict')
  if (!row) throw new Failure('not_found')
  return row.id
}

export function edit(db: Database, subject: string, sku: string, expectedVersion: number, qty?: number) {
  return db.transaction(async client => {
    if (expectedVersion === 0 && qty !== undefined) {
      // A concurrent first edit may win. Read its version in the next statement.
      await client.query('INSERT INTO ordering.carts (subject) VALUES ($1) ON CONFLICT DO NOTHING', [subject])
    }
    const id = await lockCart(client, subject, expectedVersion)
    if (qty === undefined) {
      const removed = await client.query('DELETE FROM ordering.cart_lines WHERE cart_id = $1 AND sku = $2', [id, sku])
      if (!removed.rowCount) throw new Failure('not_found')
    } else {
      const current = await cart(client, subject)
      const existing = current.items.find(item => item.sku === sku)
      if (existing?.qty === qty) return current
      if (!existing && current.items.length >= 20) throw new Failure('invalid_quantity')
      await client.query(`
        INSERT INTO ordering.cart_lines (cart_id, sku, qty) VALUES ($1, $2, $3)
        ON CONFLICT (cart_id, sku) DO UPDATE SET qty = excluded.qty`, [id, sku, qty])
    }
    await client.query(`
      UPDATE ordering.carts SET version = version + 1, updated_at = clock_timestamp()
      WHERE id = $1 AND subject = $2`, [id, subject])
    return cart(client, subject)
  })
}
