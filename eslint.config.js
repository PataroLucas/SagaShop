import { relative, resolve, sep } from 'node:path'
import tseslint from 'typescript-eslint'

const scope = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { private: 'Use the public package entry point. Application internals are private.' },
  },
  create(context) {
    const root = process.cwd()
    const unit = relative(root, context.filename).split(sep).slice(0, 2).join('/')
    function inspect(node) {
      const spec = node.value
      if (typeof spec !== 'string') {
        context.report({ node, messageId: 'private' })
        return
      }
      const isLocal = spec.startsWith('.') || spec.startsWith('/')
      const target = relative(root, resolve(context.filename, '..', spec)).split(sep).join('/')
      if (isLocal ? !target.startsWith(unit + '/') : spec.startsWith('@shop/') && !['@shop/contracts', '@shop/runtime', '@shop/service-io'].includes(spec)) {
        context.report({ node, messageId: 'private' })
      }
    }
    return {
      ImportDeclaration: node => inspect(node.source),
      ImportExpression: node => inspect(node.source),
      TSImportType: node => inspect(node.source),
      ExportAllDeclaration: node => inspect(node.source),
      ExportNamedDeclaration: node => { if (node.source) inspect(node.source) },
    }
  },
}

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '.local/**', '.tools/**'] },
  ...tseslint.configs.recommended,
  {
    files: ['apps/**/*.ts', 'packages/**/*.ts'],
    plugins: { workspace: { rules: { scope } } },
    rules: {
      'workspace/scope': 'error',
      'no-console': 'error',
      'no-empty': 'error',
      'no-throw-literal': 'error',
    },
  },
]
