import { createHmac, timingSafeEqual } from 'node:crypto'

export function cursorCodec(key: Buffer) {
  const sign = (scope: string, data: string) =>
    createHmac('sha256', key).update(JSON.stringify([scope, data])).digest('base64url')
  return {
    encode(scope: string, after: string) {
      const data = Buffer.from(after).toString('base64url')
      return data + '.' + sign(scope, data)
    },
    decode(scope: string, cursor: string) {
      const [data, signature, ...extra] = cursor.split('.')
      if (!data || !signature || extra.length || !/^[\w-]{43}$/.test(signature) ||
          !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(scope, data)))) return null
      return Buffer.from(data, 'base64url').toString()
    },
  }
}

export function page<T>(rows: T[], limit: number, cursor: (row: T) => string) {
  // Fetch limit + 1 and resume after the last emitted item, including when bytes cut a page short.
  const items = rows.slice(0, limit)
  while (true) {
    const last = items.at(-1)
    const nextCursor = last && rows.length > items.length ? cursor(last) : null
    const body = { items, nextCursor }
    if (Buffer.byteLength(JSON.stringify(body)) <= 32768) return body
    if (items.length <= 1) throw Error('Item exceeds wire budget')
    items.pop()
  }
}
