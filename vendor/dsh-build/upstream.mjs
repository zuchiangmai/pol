import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const pin = '9e7a0955611d0ce6ad198b8b750cbb90ee1d120b'
const checkout = process.argv[2]
assert.ok(checkout, 'Pass a DeepSeek Harness checkout')
for (const file of [
  'LICENSE',
  'packages/client/tsdown.client.ts',
  'packages/client/modules/src/assets.ts',
  'packages/client/web/src/platform.ts',
  'scripts/client-build-environment.ts',
  'scripts/experimental-package-policy.ts',
  'scripts/bundle-input-isolation.ts',
]) {
  let source = execFileSync('git', ['-C', checkout, 'show', pin + ':' + file], { encoding: 'utf8' })
  if (file.endsWith('/tsdown.client.ts')) source = source
    .replace('function clientConfig(', 'export function clientConfig(')
    .replace("'./modules/src/chunks.ts'", "'../../../dsh-client-modules/src/chunks.ts'")
    .replace("'./modules/src/protocol.ts'", "'../../../dsh-client-modules/src/protocol.ts'")
  assert.equal(readFileSync(new URL(file, import.meta.url), 'utf8'), source, file)
}
console.log('dsh client factory preset matches', pin)
