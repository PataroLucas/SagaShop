import { ESLint } from 'eslint'
import { expect, it } from 'vitest'

const eslint = new ESLint()
const filePath = 'apps/ordering/src/example.ts'

it.each([
  "import { order } from '../../payment/src/main.js'",
  "export * from '@shop/inventory'",
  "void import('../../../packages/contracts/src/index.js')",
  "export type Payment = import('../../payment/src/main.js').Payment",
  "export type Operation = import('../../../packages/contracts/dist/http.js').HttpOperation",
  "export type Internal = typeof import('@shop/contracts/src/http.js')",
  "import '@shop/runtime/src/server.js'",
])('rejects private imports in %s', async (source) => {
  const [file] = await eslint.lintText(source, { filePath })
  expect(file?.messages.map(message => message.ruleId)).toContain('workspace/scope')
})

it.each([
  "import '@shop/contracts'",
  "import '@shop/runtime'",
  "export type Operation = import('@shop/contracts').HttpOperation",
  "export type Group = import('./admission.js').Group",
  "export type Health = typeof import('./health.js')",
])('allows public and local imports in %s', async (source) => {
  const [file] = await eslint.lintText(source, { filePath })
  expect(file?.messages).toHaveLength(0)
})
