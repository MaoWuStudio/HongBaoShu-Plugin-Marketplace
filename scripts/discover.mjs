// SPDX-License-Identifier: MPL-2.0
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isGlobalScanError, scanMarketplace } from './lib/discovery.mjs'
import { loadAndValidateMarketplace } from './lib/schema.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Reuse the signed-in GitHub CLI locally and the read-only job token on Actions.
export async function github(endpoint, params) {
  const args = ['api', '--hostname', 'github.com', endpoint]
  if (endpoint === 'graphql') {
    for (const [key, value] of Object.entries(params)) args.push('-f', key + '=' + value)
  } else {
    args.push('--method', 'GET')
    if (endpoint.endsWith('/commits/HEAD')) args.push('--jq', '{sha}')
  }
  const child = spawn('gh', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  let body = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => { body += chunk })
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  if (code !== 0) throw new Error('GitHub read failed')
  return JSON.parse(body)
}

async function run() {
  const validation = await loadAndValidateMarketplace(root)
  if (!validation.ok) throw new Error(validation.errors.join('\n'))
  const { review, metrics } = await scanMarketplace(validation.entries, github)
  const dir = path.join(root, '.tmp', 'discovery')
  await fs.mkdir(dir, { recursive: true })
  for (const [name, data] of Object.entries({ review, metrics })) {
    await fs.writeFile(path.join(dir, name + '.json'), JSON.stringify(data, null, 2) + '\n')
  }
  console.log(`Repositories: ${metrics.repositories.length}, pending: ${review.candidates.length}, held: ${review.held.length}, errors: ${review.errors.length}`)
  if (review.errors.length) {
    console.error('Partial discovery. See .tmp/discovery/review.json and check gh auth status and API quota.')
    if (review.errors.some(isGlobalScanError)) process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
