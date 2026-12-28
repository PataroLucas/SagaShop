import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

export async function catalog({ sql, credentials, signup, login, call, current, callers, grant, compose }) {
  const account = credentials()
  await signup(account)
  let token = await login(account)
  const { subject } = await current(token)
  const categoryId = randomUUID()
  const category = { name: 'Books', slug: 'books', expectedVersion: 0 }
  const put = (path, status, body) => call('PUT', '/v1/' + path, status, body, token)
  const get = async (path, status = 200) => (await call('GET', '/v1/' + path, status)).body
  const path = 'categories/' + categoryId
  await call('PUT', '/v1/' + path, 401, category)
  await call('PUT', '/v1/' + path, 403, category, token, { 'x-permissions': 'catalog.write' })
  grant(subject, 'inventory.write', 'grant')
  token = await login(account)
  await put(path, 403, category)
  grant(subject, 'catalog.write', 'grant')
  await put(path, 401, category)
  token = await login(account)
  assert.equal((await put(path, 201, category)).body.version, 1)
  assert.equal((await put('categories/' + randomUUID(), 409, category)).body.code, 'slug_conflict')
  const second = randomUUID()
  await put('categories/' + second, 201, { ...category, slug: 'art' })
  await put(path, 200, { ...category, name: 'Literature', expectedVersion: 1 })
  await put(path, 409, { ...category, expectedVersion: 1 })
  await put(path, 409, { ...category, expectedVersion: Number.MAX_SAFE_INTEGER })
  const categories = await get('categories?limit=1')
  assert.equal(categories.items[0].slug, 'art')
  assert.equal((await get('categories?cursor=' + categories.nextCursor)).items[0].id, categoryId)
  const product = { categoryId, title: 'Node_guide', description: 'Guide', active: true,
    unitCents: 100, currency: 'BRL', expectedVersion: 0 }
  const admin = 'admin/products/'
  await put(admin + 'X', 404, { ...product, categoryId: randomUUID() })
  await put(admin + 'X', 400, { ...product, unitCents: 1.5 })
  await put(admin + 'Z', 201, { ...product, active: false })
  await get('products/Z', 404)
  assert.equal((await call('GET', '/v1/' + admin + 'Z', 200, undefined, token)).body.active, false)
  for (const sku of ['C', 'A', 'B']) await put(admin + sku, 201, product)
  await put(admin + 'D', 201, { ...product, title: 'NodeXguide' })
  await put(admin + 'E', 201, { ...product, categoryId: second })
  const edits = await Promise.all([120, 130].map(unitCents =>
    put(admin + 'A', null, { ...product, expectedVersion: 1, unitCents })))
  assert.deepEqual(edits.map(r => r.status).sort(), [200, 409])
  assert.equal((await get('products/A')).version, 2)
  const filter = 'products?q=NODE_&categoryId=' + categoryId
  const first = await get(filter + '&limit=2')
  assert.deepEqual(first.items.map(p => p.sku), ['A', 'B'])
  const last = await get(filter + '&cursor=' + first.nextCursor)
  assert.deepEqual(last.items.map(p => p.sku), ['C'])
  assert.equal(last.nextCursor, null)
  await get('products?q=other&cursor=' + first.nextCursor, 400)
  await get(filter + '&cursor=' + first.nextCursor + 'x', 400)
  for (let i = 0; i < 6; i++) await put(admin + 'BIG' + i, 201,
    { ...product, title: 'Large', description: '🧰'.repeat(2000) })
  const large = await get('products?q=large')
  assert.ok(large.items.length < 6 && large.nextCursor)
  assert.equal(large.items.length + (await get('products?q=large&cursor=' + large.nextCursor)).items.length, 6)
  callers('catalog')
  assert.equal(sql("SELECT count(*) FROM store.audit WHERE decision = 'denied'", 'catalog'), '2')
  assert.equal(sql("SELECT count(*) FROM store.audit WHERE resource = 'A' AND decision = 'accepted'", 'catalog'), '2')
  compose('stop', 'identity')
  await get('products/A')
  await put(admin + 'F', 503, product)
  await get('products/F', 404)
  compose('up', '-d', '--wait', 'identity')
  await put(admin + 'F', 201, product)
  grant(subject, 'catalog.write', 'revoke')
  await put(admin + 'G', 401, product)
  token = await login(account)
  await put(admin + 'G', 403, product)
  await get('products/G', 404)
  grant(subject, 'catalog.write', 'grant')
  const staffToken = await login(account)
  console.log('PASS Catalog filters, cursor, byte limit, version race, audit, role and Identity outage')
  return staffToken
}
