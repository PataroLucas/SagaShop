import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { cursorCodec, page } from '../src/pages.js'

const codec = cursorCodec(randomBytes(32))
it('rejects edited cursors, changes of filter and reuse across collections', () => {
  const encoded = codec.encode('products:abc', 'SKU-1')
  expect(codec.decode('products:abc', encoded)).toBe('SKU-1')
  expect(codec.decode('products:xyz', encoded)).toBeNull()
  expect(codec.decode('categories', encoded)).toBeNull()
  expect(codec.decode('products:abc', encoded + 'x')).toBeNull()
})

it('counts UTF-8 and the continuation cursor in the page limit', () => {
  const products = Array.from({ length: 10 }, (_, i) => ({ sku: String(i), text: '🧰'.repeat(2000) }))
  const result = page(products, 10, row => codec.encode('products', row.sku))
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(32768)
  expect(result.items).toHaveLength(4)
  expect(codec.decode('products', result.nextCursor!)).toBe('3')
})
