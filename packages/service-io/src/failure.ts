import type { ProblemCode } from '@shop/contracts'

export class Failure extends Error {
  constructor(readonly code: ProblemCode, options?: ErrorOptions) {
    super(code, options)
  }
}
