// SPDX-License-Identifier: MPL-2.0
import { loadModeration } from './lib/moderation.mjs'
import { readBrowserCatalog } from './lib/browser-catalog.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAndValidateMarketplace } from './lib/schema.mjs'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseRootArg(argv) {
  const idx = argv.indexOf('--root')
  return idx >= 0 && argv[idx + 1] ? path.resolve(argv[idx + 1]) : defaultRoot
}

async function main() {
  const root = parseRootArg(process.argv.slice(2))
  await loadModeration(root)
  await readBrowserCatalog(root)
  const result = await loadAndValidateMarketplace(root)
  if (!result.ok) {
    console.error(`Marketplace validation failed with ${result.errors.length} error(s):`)
    for (const error of result.errors) {
      console.error(`  - ${error}`)
    }
    process.exitCode = 1
    return
  }
  console.log(`Marketplace validation passed: ${result.entries.length} entries across ${result.shelves.length} shelves.`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
