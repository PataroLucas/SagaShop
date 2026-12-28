import { createHash, randomUUID } from 'node:crypto'
import { problem, type HttpResponse } from '@shop/contracts'
import { Failure, json, type Connection, type Database, type ReadPeer } from '@shop/service-io'

const digest = (value: string) => createHash('sha256').update(value).digest()
export type Change = { delta: number, reason: 'RECEIPT' | 'CORRECTION' }
type Stock = { sku: string, onHand: string, reserved: string, version: string }
type Result = { fingerprint: Buffer, status: 201 | 409, body: object }
const projection = 'sku, on_hand AS "onHand", reserved, version'

function counters(row: Stock) {
  return { sku: row.sku, onHand: Number(row.onHand), reserved: Number(row.reserved), version: Number(row.version) }
}

export async function stock(db: Database, sku: string) {
  const { rows } = await db.run('http', client =>
    client.query<Stock>(`SELECT ${projection} FROM inventory.stock WHERE sku = $1`, [sku]))
  if (!rows[0]) throw new Failure('not_found')
  const item = counters(rows[0])
  return json(200, { ...item, available: item.onHand - item.reserved })
}

export async function adjust(db: Database, read: ReadPeer, subject: string, sku: string, key: string,
  { delta, reason }: Change, traceId: string) {
  const keyDigest = digest(key)
  const fingerprint = digest(JSON.stringify(['POST', '/v1/admin/stock/' + sku + '/adjustments', delta, reason]))
  const identity = [subject, keyDigest]
  async function replay(client: Connection): Promise<HttpResponse | undefined> {
    const { rows: [row] } = await client.query<Result>(`
      SELECT fingerprint, status, body FROM inventory.requests
      WHERE subject = $1 AND action = 'adjust_stock' AND key_digest = $2`, identity)
    if (!row) return
    if (!row.fingerprint.equals(fingerprint)) throw new Failure('key_conflict')
    if (row.status === 201) return json(201, row.body)
    return { status: 409, headers: problem('stock_conflict', traceId).headers, body: row.body }
  }

  const existing = await db.run('lookup', replay)
  if (existing) return existing
  let lookupError: Failure | undefined
  try {
    await read('GET /internal/v1/products/{sku}', { params: { sku } })
  } catch (error) {
    if (!(error instanceof Failure)) throw error
    lookupError = error
  }

  return db.transaction(async client => {
    // Even on a failed read, an in-flight winner can have committed while we waited.
    const claim = await client.query(`
      INSERT INTO inventory.requests (subject, action, key_digest, fingerprint)
      VALUES ($1, 'adjust_stock', $2, $3) ON CONFLICT DO NOTHING`, [...identity, fingerprint])
    if (!claim.rowCount) {
      const winner = await replay(client)
      if (!winner) throw new Failure('retry_later')
      return winner
    }
    if (lookupError) throw lookupError

    // A missing row can only be opened by a positive adjustment. The conflict
    // branch re-evaluates the guard on the current, locked stock counters.
    const update = delta > 0 ? `
      INSERT INTO inventory.stock AS s (sku, on_hand, version) VALUES ($1, $2, 1)
      ON CONFLICT (sku) DO UPDATE SET on_hand = s.on_hand + $2, version = s.version + 1
      WHERE s.on_hand + $2 <= 9007199254740991` : `
      UPDATE inventory.stock SET on_hand = on_hand + $2, version = version + 1
      WHERE sku = $1 AND on_hand + $2 >= reserved`
    const { rows: [row] } = await client.query<Stock>(update + ' RETURNING ' + projection, [sku, delta])
    let response: HttpResponse
    if (row) {
      const adjustmentId = randomUUID()
      await client.query(`
        INSERT INTO inventory.adjustments (id, sku, actor, key_digest, delta, reason)
        VALUES ($1, $2, $3, $4, $5, $6)`, [adjustmentId, sku, subject, keyDigest, delta, reason])
      response = json(201, { adjustmentId, ...counters(row) })
    } else response = problem('stock_conflict', traceId)
    await client.query(`
      UPDATE inventory.requests SET status = $3, body = $4
      WHERE subject = $1 AND action = 'adjust_stock' AND key_digest = $2`, [...identity, response.status, response.body])
    return response
  })
}

export async function availability(db: Database, items: { sku: string, qty: number }[]) {
  const { rows } = await db.run('http', client => client.query<{ sku: string, available: boolean }>(`
    SELECT batch.sku, COALESCE(s.on_hand - s.reserved >= batch.qty, false) AS available
    FROM unnest($1::text[], $2::int[]) WITH ORDINALITY AS batch(sku, qty, position)
    LEFT JOIN inventory.stock AS s USING (sku)
    ORDER BY batch.position`, [items.map(item => item.sku), items.map(item => item.qty)]))
  return json(200, { items: rows })
}
