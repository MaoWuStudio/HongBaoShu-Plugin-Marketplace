// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { buildMarketplaceCatalog } from './build-catalog.mjs'
import { requireReleasePins } from './lib/release-pins.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Produce a review packet only. Never write to entries/, an HBS checkout, or a release branch.
export function candidateFor(entry, evidence) {
  const source = entry.source
  if (source.kind === 'github' && !source.ref) {
    const rows = evidence.github.filter(item => item.id === entry.id)
    const [row] = rows
    if (rows.length !== 1 || row.repository.toLowerCase() !== source.repository.toLowerCase() || !/^[0-9a-f]{40}$/u.test(row.commit)
      || !/^[0-9a-f]{64}$/u.test(row.githubIdentity) || !/^[0-9a-f]{64}$/u.test(row.qualityDigest)) {
      throw new Error('Missing or ambiguous review evidence for ' + entry.id)
    }
    return { ...entry, source: { ...source, ref: row.commit }, githubIdentity: row.githubIdentity, qualityDigest: row.qualityDigest }
  }
  if (source.kind === 'mcp-stdio' && source.command === 'npx') {
    const index = ['-y', '--yes'].includes(source.args[0]) ? 1 : 0
    const spec = source.args[index]
    if (!spec.endsWith('@latest')) return entry
    const rows = evidence.stdio.filter(item => item.id === entry.id)
    const [row] = rows
    if (rows.length !== 1 || row.name + '@latest' !== spec || !/^sha512-[A-Za-z0-9+/]+=*$/u.test(row.integrity)
      || !/^\d+\.\d+\.\d+$/u.test(row.version)) throw new Error('Missing package evidence for ' + entry.id)
    const fixed = row.name + '@' + row.version
    // Update the translated launch examples as well as the package spec.
    return JSON.parse(JSON.stringify(entry).replaceAll(spec, fixed))
  }
  return entry
}

export async function stage(file, metricsFile) {
  const review = JSON.parse(await fs.readFile(file, 'utf8'))
  if (!Array.isArray(review.held) || review.held.length) throw new Error('Resolve held candidates before rehearsing')
  const validation = await loadAndValidateMarketplace(root)
  if (!validation.ok) throw new Error('Invalid market source')
  const entries = validation.entries.map(entry => candidateFor(entry, review))
  requireReleasePins(entries)
  const changed = entries.filter((entry, index) => entry !== validation.entries[index])
  const dir = path.join(root, '.tmp')
  await fs.mkdir(dir, { recursive: true })
  const workspace = await fs.mkdtemp(path.join(dir, 'candidate-review-'))
  await fs.mkdir(path.join(workspace, 'entries'))
  for (const name of ['shelves.json', 'browser-extensions.v1.json', 'icons', 'plugins', 'moderation']) {
    await fs.cp(path.join(root, name), path.join(workspace, name), { recursive: true })
  }
  const write = (file, value) => fs.writeFile(path.join(workspace, file), JSON.stringify(value, null, 2) + '\n')
  for (const entry of entries) await write('entries/' + entry.id + '.json', entry)
  const { catalog } = await buildMarketplaceCatalog({ root: workspace, release: true, metricsFile,
    baseUrl: 'https://raw.githubusercontent.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/catalog-dist' })
  await write('plugin-marketplace-catalog.proposed.json', { schemaVersion: 1, entries: catalog.entries })
  await write('review.json', { simulationOnly: true, approved: false, published: false, count: catalog.entries.length,
    candidates: changed.map(entry => ({ id: entry.id, source: entry.source, status: 'requires-independent-review' })),
    github: review.github, stdio: review.stdio })
  return { workspace, candidates: changed.length, count: catalog.entries.length, ranked: catalog.entries.filter(e => e.hotRank).length }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(await stage(process.argv[2] ?? '.tmp/discovery/quality-candidates.json', process.argv[3]))
}
