import { Failure, type Database, type ReadPeer } from '@shop/service-io'
import { cart, lockCart, type Item } from './cart.js'

type Offer = { sku: string, title: string, version: number, unitCents: number, currency: 'BRL' }
type Hint = { sku: string, available: boolean }
type Issued = { id: string, expires_at: Date }

function batch(body: object) {
  return { body: Buffer.from(JSON.stringify(body)), headers: { 'content-type': 'application/json' } }
}

// Private reads have already passed the v1 schema, including exact SKU coverage.
async function prices(read: ReadPeer, items: Item[]) {
  const response = await read('POST /internal/v1/prices', batch({ skus: items.map(i => i.sku) }))
  return (response as { offers: Offer[] }).offers
}

async function availability(read: ReadPeer, items: Item[]) {
  try {
    const response = await read('POST /internal/v1/availability', batch({ items }))
    return (response as { items: Hint[] }).items
  } catch (error) {
    if (error instanceof Failure && error.code === 'dependency_unavailable') return undefined
    throw error
  }
}

export function priceCart(items: Item[], offers: Offer[], hints?: Hint[]) {
  const bySku = new Map(offers.map(offer => [offer.sku, offer]))
  const stock = new Map(hints?.map(item => [item.sku, item.available]))
  let total = 0n
  const lines = items.map(({ sku, qty }) => {
    const offer = bySku.get(sku)
    if (!offer || (hints && !stock.has(sku))) throw new Failure('unexpected')
    const { unitCents, title, version } = offer
    if (offer.currency !== 'BRL' || !Number.isSafeInteger(unitCents) || unitCents < 1 || unitCents > 100_000_000) {
      throw new Failure('invalid_amount')
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new Failure('invalid_quantity')
    const cents = BigInt(qty) * BigInt(unitCents)
    if (cents < 1n || cents > 9_900_000_000n) throw new Failure('invalid_amount')
    total += cents
    return {
      sku, qty, title, unitCents, offerVersion: version, lineCents: Number(cents),
      advisory: !hints ? 'UNKNOWN' : stock.get(sku) ? 'AVAILABLE' : 'INSUFFICIENT',
    }
  })
  if (total < 1n || total > 198_000_000_000n) throw new Failure('invalid_amount')
  return { currency: 'BRL', totalCents: Number(total), lines }
}

export async function issueQuote(db: Database, read: ReadPeer, subject: string, cartVersion: number) {
  const { items, version } = await db.run('http', client => cart(client, subject))
  if (version !== cartVersion) throw new Failure('version_conflict')
  if (!items.length) throw new Failure('empty_cart')

  // Release the connection before contacting either dependency.
  const [offers, hints] = await Promise.all([prices(read, items), availability(read, items)])
  const snapshot = priceCart(items, offers, hints)
  return db.transaction(async client => {
    const cartId = await lockCart(client, subject, cartVersion)
    const { rows: [issued] } = await client.query<Issued>(`
      WITH decision AS (SELECT date_trunc('milliseconds', clock_timestamp()) AS issued)
      INSERT INTO ordering.quotes (subject, cart_id, cart_version, total_cents, currency, issued_at, expires_at)
      SELECT $1, $2, $3, $4, $5, issued, issued + interval '120 seconds' FROM decision
      RETURNING id, expires_at`, [subject, cartId, cartVersion, snapshot.totalCents, snapshot.currency])
    if (!issued) throw new Failure('retry_later')
    await client.query(`
      INSERT INTO ordering.quote_lines (quote_id, sku, qty, title, unit_cents, offer_version, advisory)
      SELECT $1, sku, qty, title, "unitCents", "offerVersion", advisory
      FROM jsonb_to_recordset($2::jsonb) AS lines(
        sku text, qty smallint, title text, "unitCents" bigint, "offerVersion" bigint, advisory text
      )`, [issued.id, JSON.stringify(snapshot.lines)])
    return { quoteId: issued.id, cartVersion, expiresAt: issued.expires_at.toISOString(), ...snapshot }
  })
}
