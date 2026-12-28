import { createHmac, timingSafeEqual } from 'node:crypto'
import { Failure, json, type Database } from '@shop/service-io'

// Keep the full timestamp for the keyset even though the HTTP representation uses milliseconds.
const orders = `
  SELECT o.id, o.created_at::text AS position, jsonb_build_object(
    'orderId',o.id,'quoteId',o.quote_id,'status',o.state,'version',o.version,'reason',o.reason,
    'createdAt',to_char(o.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(o.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'totalCents',o.total_cents,'currency',o.currency,'lines',(
      SELECT jsonb_agg(jsonb_build_object('sku',sku,'qty',qty,'title',title,'offerVersion',offer_version,
        'unitCents',unit_cents,'lineCents',qty*unit_cents) ORDER BY sku)
      FROM ordering.order_lines WHERE order_id=o.id)) AS item
  FROM ordering.orders o WHERE o.subject=$1`
const notifications = `
  SELECT n.id, n.created_at::text AS position, jsonb_build_object(
    'id',n.id,'orderId',o.id,'kind',n.kind,'orderVersion',n.order_version,
    'createdAt',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS item
  FROM ordering.notices n JOIN ordering.orders o ON o.id=n.order_id WHERE o.subject=$1`

type Row = { id: string, position: string, item: object }

export function detail(db: Database, subject: string, id: string) {
  return db.run('http', async client => {
    const { rows: [row] } = await client.query<Row>(orders + ' AND o.id=$2', [subject, id])
    if (!row) throw new Failure('not_found')
    return json(200, row.item)
  })
}

export async function history(db: Database, key: Buffer, subject: string, kind: 'orders' | 'notifications',
  query: Record<string, unknown>) {
  const status = query.status ?? null
  const limit = Number(query.limit)
  const sign = (data: string) => createHmac('sha256', key)
    .update(JSON.stringify([subject, kind, status, data])).digest('base64url')
  function cursor(row: Row) {
    const data = Buffer.from(row.position + '|' + row.id).toString('base64url')
    return data + '.' + sign(data)
  }
  let position: string | undefined
  let id: string | undefined
  if (query.cursor !== undefined) {
    const match = /^([A-Za-z0-9_-]{1,180})\.([A-Za-z0-9_-]{43})$/.exec(String(query.cursor))
    if (!match || !timingSafeEqual(Buffer.from(sign(match[1]!)), Buffer.from(match[2]!))) throw new Failure('invalid_request')
    const parts = Buffer.from(match[1]!, 'base64url').toString().split('|')
    position = parts[0]
    id = parts[1]
  }
  const isOrders = kind === 'orders'
  const alias = isOrders ? 'o' : 'n'
  const sql = (isOrders ? orders : notifications) + `
    AND ($2::timestamptz IS NULL OR (${alias}.created_at,${alias}.id) < ($2,$3))
    AND ($4::text IS NULL OR o.state=$4)
    ORDER BY ${alias}.created_at DESC, ${alias}.id DESC LIMIT $5`
  const { rows } = await db.run('http', client => client.query<Row>(sql, [subject, position, id, status, limit + 1]))
  const items: object[] = []
  let nextCursor: string | null = null
  for (const [index, row] of rows.slice(0, limit).entries()) {
    const next = index + 1 < rows.length ? cursor(row) : null
    if (Buffer.byteLength(JSON.stringify({ items: [...items, row.item], nextCursor: next })) > 32768) break
    items.push(row.item)
    nextCursor = next
  }
  if (rows.length && !items.length) throw Error('Oversized order')
  return json(200, { items, nextCursor })
}
