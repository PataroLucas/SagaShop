import { problem } from '@shop/contracts'
import { success, type Context, type database } from '@shop/runtime'
import { cursorCodec, page } from './pages.js'

export const fields = `sku, category_id AS "categoryId", title, description, active,
  unit_cents AS "unitCents", currency, version`

export function reads(db: ReturnType<typeof database>, key: Buffer) {
  const codec = cursorCodec(key)

  async function browse({ operation, query, traceId }: Context) {
    const categories = operation === 'GET /v1/categories'
    const category = typeof query.categoryId === 'string' ? query.categoryId.toLowerCase() : null
    const q = String(query.q ?? '').trim().normalize('NFC').toLowerCase()
    if (!q.isWellFormed() || q.includes('\0')) return problem('invalid_request', traceId)
    const scope = JSON.stringify([operation, categories ? 'slug' : 'sku', category, q])
    const after = query.cursor ? codec.decode(scope, String(query.cursor)) : ''
    if (after === null) return problem('invalid_request', traceId)
    const limit = Number(query.limit)
    if (categories) {
      const rows = await db.query<{ slug: string }>(
        'SELECT id, name, slug, version FROM store.categories WHERE slug > $1 ORDER BY slug LIMIT $2',
        [after, limit + 1])
      return success(200, page(rows, limit, row => codec.encode(scope, row.slug)))
    }
    // starts_with treats %, _ and backslash literally.
    const rows = await db.query<{ sku: string }>(`SELECT ${fields} FROM store.products
      WHERE active AND sku > $1 AND ($2::uuid IS NULL OR category_id = $2)
        AND starts_with(lower(normalize(btrim(title), NFC)), $3)
      ORDER BY sku LIMIT $4`, [after, category, q, limit + 1])
    return success(200, page(rows, limit, row => codec.encode(scope, row.sku)))
  }

  async function product({ operation, params, traceId }: Context) {
    const internal = operation === 'GET /internal/v1/products/{sku}'
    const activeOnly = operation === 'GET /v1/products/{sku}'
    const [row] = await db.query(`SELECT ${internal ? 'sku, active' : fields} FROM store.products
      WHERE sku = $1 AND (active OR NOT $2)`, [params.sku, activeOnly])
    return row ? success(200, row) : problem('not_found', traceId)
  }

  async function prices({ body, traceId }: Context) {
    const skus = body?.skus as string[]
    const offers = await db.query(`SELECT sku, title, version, unit_cents AS "unitCents", currency
      FROM store.products WHERE active AND sku = ANY($1::text[])`, [skus])
    return offers.length === skus.length ? success(200, { offers }) : problem('offer_unavailable', traceId)
  }
  return { browse, product, prices }
}
