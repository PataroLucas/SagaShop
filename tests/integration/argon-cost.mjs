import { argon2, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'

const derive = promisify(argon2)
const mib = bytes => Math.round(bytes / 1024 / 1024)
const read = file => mib(Number(readFileSync('/sys/fs/cgroup/' + file, 'utf8')))
console.log('Memory limit (MiB)', read('memory.max'))
for (const memory of [19456, 32768]) {
  const pair = () => Promise.all([0, 1].map(() => derive('argon2id', {
    message: randomBytes(32), nonce: randomBytes(16), memory, passes: 2, parallelism: 1, tagLength: 32,
  })))
  await pair()
  const samples = []
  for (let i = 0; i < 10; i++) {
    const start = performance.now()
    await pair()
    samples.push(Math.round(performance.now() - start))
  }
  samples.sort((a, b) => a - b)
  console.log({ memoryKiB: memory, medianPairMs: samples[4], maxPairMs: samples[9],
    cgroupPeakMiB: read('memory.peak') })
}
