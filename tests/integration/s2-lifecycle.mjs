import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'

async function freePort(requested = 0) {
  const server = createServer()
  server.listen(requested, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

async function interrupt(signal, port) {
  const env = { ...process.env, S2_TEST_PORT: String(port) }
  const child = spawn(process.execPath, ['tests/integration/s2.mjs'], {
    env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000,
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  let lab
  let published
  for await (const line of lines) {
    if (line.startsWith('Isolated lab ')) lab = line.split(' ').at(-1)
    if (!line.startsWith('PASS HTTPS,')) continue
    assert.match(lab, /^shop-s2-test-[a-f0-9]{10}$/)
    const args = ['infrastructure/compose/s2.sh', 'port', 'proxy', '8443']
    published = execFileSync('sh', args, { env: { ...env, LAB: lab }, encoding: 'utf8' }).trim()
    child.kill(signal)
    break
  }
  const [code] = await closed
  assert.ok(published, 'Suite stopped before the interruption check')
  const filter = 'label=com.docker.compose.project=' + lab
  const remaining = args => execFileSync('docker', [...args, '--filter', filter], { encoding: 'utf8' }).trim()
  const containers = remaining(['ps', '-aq'])
  const networks = remaining(['network', 'ls', '-q'])
  if (containers || networks) {
    execFileSync('sh', ['infrastructure/compose/s2.sh', 'down'], { env: { ...env, LAB: lab } })
    assert.fail('Interrupted run left containers or networks behind')
  }
  assert.equal(code, signal === 'SIGINT' ? 130 : 143)
  assert.match(published, /^127\.0\.0\.1:[1-9]\d*$/)
  if (port) assert.equal(published, '127.0.0.1:' + port)
  await freePort(Number(published.split(':')[1]))
  console.log('PASS', signal, 'released', published, 'and removed the isolated containers and networks')
}

await interrupt('SIGINT', await freePort())
await interrupt('SIGTERM', 0)
