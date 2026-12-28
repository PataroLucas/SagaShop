import { problem, type HttpResponse } from '@shop/contracts'
import { success, type Context, type database, type upstream } from '@shop/runtime'
import { fields } from './reads.js'

type Store = ReturnType<typeof database>
type Authority = ReturnType<typeof upstream>
const audit = 'INSERT INTO store.audit(actor, action, resource, request_id, decision)'

function mutation(req: Context, create: boolean) {
  const data = req.body!
  if (req.operation === 'PUT /v1/categories/{id}') {
    const values = [data.name, data.slug]
    return {
      values: create ? values : [...values, data.expectedVersion],
      sql: (create
        ? 'INSERT INTO store.categories(id, name, slug) VALUES ($3::text::uuid,$5,$6) ON CONFLICT (id) DO NOTHING'
        : 'UPDATE store.categories SET name=$5, slug=$6, version=version+1 WHERE id=$3::text::uuid AND version=$7::bigint')
        + ' RETURNING id, name, slug, version',
    }
  }
  const values = [data.categoryId, data.title, data.description, data.unitCents, data.currency, data.active]
  return {
    values: create ? values : [...values, data.expectedVersion],
    sql: (create
      ? `INSERT INTO store.products(sku, category_id, title, description, unit_cents, currency, active)
          VALUES ($3,$5,$6,$7,$8,$9,$10) ON CONFLICT (sku) DO NOTHING`
      : `UPDATE store.products SET category_id=$5, title=$6, description=$7, unit_cents=$8, currency=$9,
          active=$10, version=version+1, updated_at=clock_timestamp() WHERE sku=$3 AND version=$11::bigint`)
        + ' RETURNING ' + fields,
  }
}

export function staff(db: Store, identity: Authority, read: (req: Context) => Promise<HttpResponse>) {
  return async (req: Context): Promise<HttpResponse> => {
    const { traceId, authorization, operation, params } = req
    // No database permit or transaction spans the authorization request.
    const reply = await identity.call({
      operation: 'POST /internal/v1/introspect', traceId, authorization, params: {}, query: {},
    })
    if (reply.status === 401) return problem('unauthorized', traceId)
    if (reply.status === 502) return problem('unexpected', traceId, { status: 502 })
    if (reply.status !== 200) return problem('dependency_unavailable', traceId, { retryAfter: 1 })
    // The private response schema has already checked both fields.
    const { subject, permissions } = reply.body as { subject: string, permissions: string[] }
    const auditValues = [subject, operation, params.sku ?? params.id, traceId]
    if (!permissions.includes('catalog.write')) {
      await db.query(audit + " VALUES ($1,$2,$3,$4,'denied')", auditValues)
      return problem('forbidden', traceId)
    }
    if (operation === 'GET /v1/admin/products/{sku}') return read(req)
    if (Object.values(req.body!).some(v => typeof v === 'string' && (!v.isWellFormed() || v.includes('\0')))) {
      return problem('invalid_request', traceId)
    }
    const create = req.body?.expectedVersion === 0
    const change = mutation(req, create)
    try {
      // Both the version comparison and the audit record commit with the mutation.
      const [row] = await db.query(`WITH changed AS (${change.sql}), recorded AS (
        ${audit} VALUES ($1,$2,$3,$4,CASE WHEN EXISTS (SELECT FROM changed) THEN 'accepted' ELSE 'conflict' END)
      ) SELECT * FROM changed`, [...auditValues, ...change.values])
      if (!row) return problem('version_conflict', traceId)
      return success(create ? 201 : 200, params.id ? { ...row, id: params.id } : row)
    } catch (error) {
      if (error instanceof Error && 'constraint' in error) {
        if (error.constraint === 'categories_slug_key') return problem('slug_conflict', traceId)
        if (error.constraint === 'products_category_id_fkey') return problem('not_found', traceId)
      }
      throw error
    }
  }
}
