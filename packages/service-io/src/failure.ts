import { problem, type ProblemCode } from '@shop/contracts'

export class Failure extends Error {
  readonly retryAfter: number | undefined

  constructor(readonly code: ProblemCode, options?: ErrorOptions & { retryAfter?: number }) {
    super(code, options)
    this.retryAfter = options?.retryAfter
  }
}

export class UnknownCommit extends Failure {
  constructor(cause: unknown) {
    super('unexpected', { cause })
  }
}

export function httpProblem(error: unknown, traceId: string) {
  if (error instanceof UnknownCommit) return problem(error.code, traceId)
  if (error instanceof Failure) return problem(error.code, traceId, { retryAfter: error.retryAfter ?? 1, status: 502 })
  if (error instanceof Error && 'statusCode' in error) {
    const code = error.statusCode === 413 ? 'body_too_large' : error.statusCode === 415 ? 'unsupported_media' : 'invalid_request'
    return problem(code, traceId)
  }
  return problem('unexpected', traceId)
}
