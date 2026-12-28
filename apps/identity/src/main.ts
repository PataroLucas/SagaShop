import { createHash, randomBytes } from 'node:crypto'
import { problem } from '@shop/contracts'
import { database, serve, success, type Context } from '@shop/runtime'
import { digestToken, hashPassword, verifyPassword } from './password.js'

const db = database('identity', `
  has_column_privilege('auth.users', 'salt', 'INSERT')
  AND has_column_privilege('auth.users', 'password_hash', 'SELECT')
  AND has_function_privilege('auth.admit(bytea)', 'EXECUTE')
  AND has_function_privilege('auth.issue(uuid,integer,bytea)', 'EXECUTE')
  AND has_function_privilege('auth.inspect(bytea,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('auth.change_grant(uuid,text,text)', 'EXECUTE')`)

const dummy = await hashPassword(randomBytes(32).toString('hex'))
interface Credential {
  subject: string
  credential_version: number
  hash: Buffer
  salt: Buffer
}

async function credentials({ operation, body, traceId }: Context) {
  const email = String(body?.email).trim().toLowerCase()
  const password = String(body?.password)
  if (!email.isWellFormed() || !password.isWellFormed() || email.includes('\0') || Buffer.byteLength(password) > 512) {
    return problem('invalid_request', traceId)
  }
  if (operation === 'POST /v1/users') {
    const { hash, salt } = await hashPassword(password)
    await db.query(`INSERT INTO auth.users(email_normalized, password_hash, salt)
      VALUES ($1,$2,$3) ON CONFLICT (email_normalized) DO NOTHING`, [email, hash, salt])
    return success(202, {})
  }

  const bucket = createHash('sha256').update(email).digest()
  const [limit] = await db.query<{ admitted: boolean }>('SELECT auth.admit($1) AS admitted', [bucket])
  if (!limit?.admitted) return problem('rate_limited', traceId, { retryAfter: 60 })
  const [user] = await db.query<Credential>(`SELECT subject, password_hash AS hash, salt, credential_version
    FROM auth.users WHERE email_normalized = $1`, [email])
  const valid = await verifyPassword(password, user ?? dummy)
  if (!valid || !user) return problem('unauthorized', traceId)

  const accessToken = randomBytes(32).toString('base64url')
  const [row] = await db.query<{ expiry: Date | null }>('SELECT auth.issue($1,$2,$3) AS expiry',
    [user.subject, user.credential_version, digestToken('Bearer ' + accessToken)])
  if (!row?.expiry) return problem('unauthorized', traceId)
  return success(201, { accessToken, tokenType: 'Bearer', absoluteExpiresAt: row.expiry.toISOString(), idleSeconds: 1800 })
}

async function inspect({ operation, authorization, traceId }: Context) {
  const digest = digestToken(authorization)
  if (!digest) return problem('unauthorized', traceId)
  const logout = operation === 'DELETE /v1/sessions/current'
  const [session] = await db.query<{ subject: string, permissions: string[], absolute_end: Date }>(
    'SELECT * FROM auth.inspect($1,$2)', [digest, logout])
  if (!session) return problem('unauthorized', traceId)
  if (logout) return success(204)
  return success(200, { subject: session.subject, permissions: session.permissions,
    absoluteExpiresAt: session.absolute_end.toISOString() })
}

serve({
  name: 'identity', ready: db.ready, close: db.close,
  routes: {
    'POST /v1/users': credentials, 'POST /v1/sessions': credentials,
    'GET /v1/sessions/current': inspect, 'DELETE /v1/sessions/current': inspect,
    'POST /internal/v1/introspect': inspect,
  },
})
