import { Ajv } from 'ajv'

export const maxWireBodyBytes = 32 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

// Node supplies the original number token to the reviver. A rounded integer
// must fail numeric schemas, even when the fraction is below Number precision.
function preserveFractions(_key: string, value: unknown, context?: { source?: string }) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return value
  const token = context?.source
  if (!token || !/[.eE]/.test(token)) return value
  const [mantissa = '', exponent = '0'] = token.split(/[eE]/)
  const digits = mantissa.replace(/[-.]/g, '')
  const scale = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent)
  if (scale <= 0) return value
  // A whole number has only zeroes to the right of the shifted decimal point.
  return /[1-9]/.test(digits.slice(-scale)) ? Number.NaN : value
}

export function parseWireBody(bytes: Uint8Array): unknown {
  if (bytes.byteLength > maxWireBodyBytes) return null
  try {
    return JSON.parse(decoder.decode(bytes), preserveFractions)
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) return null
    throw error
  }
}

export const id = { type: 'string', pattern: '^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$' }
export const integer = (minimum: number, maximum = Number.MAX_SAFE_INTEGER) => ({ type: 'integer', minimum, maximum })
export const text = (maxLength: number, minLength = 1) => ({ type: 'string', minLength, maxLength })
export const oneOf = (...values: string[]) => ({ type: 'string', enum: values })
export const instant = { type: 'string', format: 'utc' }
export const sku = { type: 'string', pattern: '^[A-Z0-9_-]{1,32}$' }
export const quantity = integer(1, 99)
export const currency = { const: 'BRL' }
export const amount = integer(1, 198_000_000_000)
export const array = (items: object, maxItems = 20, minItems = 1) => ({ type: 'array', items, minItems, maxItems })
export function record(properties: Record<string, object>, optional: string[] = []) {
  return {
    type: 'object', properties, additionalProperties: false,
    required: Object.keys(properties).filter(key => !optional.includes(key)),
  }
}
export function validator(stripUnknown = false) {
  const ajv = new Ajv({ removeAdditional: stripUnknown, ownProperties: true, strict: true })
  ajv.addFormat('utc', (input: string) => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(input)) return false
    const date = new Date(input)
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 19) === input.slice(0, 19)
  })
  return ajv
}
