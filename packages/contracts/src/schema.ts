import { Ajv } from 'ajv'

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
