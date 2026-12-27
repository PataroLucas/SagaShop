import { ESLint } from 'eslint'
import { expect, it } from 'vitest'

const eslint = new ESLint()
it.each([
  "import { order } from '../../payment/src/main.js'",
  "export * from '@shop/inventory'",
  "void import('../../../packages/contracts/src/index.js')",
])('rejects private imports in %s', async (source) => {
  const [file] = await eslint.lintText(source, { filePath: 'apps/ordering/src/example.ts' })
  expect(file?.messages.map(message => message.ruleId)).toContain('workspace/scope')
})

it('allows the public contract entry point', async () => {
  const [file] = await eslint.lintText("import '@shop/contracts'", { filePath: 'apps/ordering/src/example.ts' })
  expect(file?.messages).toHaveLength(0)
})
