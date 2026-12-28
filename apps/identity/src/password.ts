import { argon2, createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { permits } from '@shop/runtime'

const run = permits(2, 4)
const derive = (message: string, nonce: Buffer) => run(() => new Promise<Buffer>((resolve, reject) => {
  argon2('argon2id', { message, nonce, memory: 19456, passes: 2, parallelism: 1, tagLength: 32 },
    (error, key) => error ? reject(error) : resolve(key))
}), 250)

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return { salt, hash: await derive(password, salt) }
}

export async function verifyPassword(password: string, stored: { hash: Buffer, salt: Buffer }) {
  return timingSafeEqual(stored.hash, await derive(password, stored.salt))
}

export function digestToken(authorization: string) {
  const token = authorization.slice(7)
  if (!/^Bearer [a-z0-9_-]{43}$/i.test(authorization) ||
      Buffer.from(token, 'base64url').toString('base64url') !== token) return null
  return createHash('sha256').update(token).digest()
}
