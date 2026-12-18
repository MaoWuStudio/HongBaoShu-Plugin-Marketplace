// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { github } from './discover.mjs'
import { inspectCandidate } from './lib/discovery.mjs'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { collectMetrics } from './operations.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Recheck chosen revisions without switching to HEAD, running code, installing a package
// or converting a successful static check into a published decision.
export async function verifyCandidates(entries, plan, read, request) {
  const result = { approved: false, published: false, simulationOnly: true, github: [], stdio: [], held: [] }
  for (const entry of entries) {
    const { id, source } = entry
    try {
      if (source.kind === 'github' && !source.ref) {
        const repository = source.repository.toLowerCase()
        const rows = plan.github.filter(item => item.id === id)
        const [row] = rows
        if (rows.length !== 1 || repository !== row.repository.toLowerCase() || !/^[a-f0-9]{40}$/u.test(row.commit)) throw Error()
        const repo = await read('repos/' + repository)
        if (repo.full_name.toLowerCase() !== repository || repo.private !== false || repo.visibility !== 'public'
          || repo.archived !== false || repo.disabled !== false || !Number.isSafeInteger(repo.owner?.id) || !Number.isSafeInteger(repo.id)) throw Error()
        const item = await inspectCandidate(read, { repository, ownerId: repo.owner.id, repositoryId: repo.id },
          { ...source, ref: row.commit }, entry)
        if (item.reason || item.githubIdentity !== row.githubIdentity) {
          result.held.push({ id, reason: item.reason ?? 'upstream-identity-changed' })
          continue
        }
        result.github.push({ id, repository, commit: row.commit, version: item.version, manifestPath: item.manifestPath,
          checkedBlobs: item.checkedBlobs, publisher: item.publisher, githubIdentity: item.githubIdentity,
          qualityDigest: item.qualityDigest, reason: 'requires-initial-review' })
      } else if (source.kind === 'mcp-stdio' && source.command === 'npx') {
        const spec = source.args[['-y', '--yes'].includes(source.args[0]) ? 1 : 0]
        if (!spec.endsWith('@latest')) continue
        const rows = plan.stdio.filter(item => item.id === id)
        const [row] = rows
        if (rows.length !== 1 || row.name + '@latest' !== spec || !/^\d+\.\d+\.\d+$/u.test(row.version)
          || !/^sha512-[A-Za-z0-9+/]+=*$/u.test(row.integrity)) throw Error()
        const response = await request('https://registry.npmjs.org/' + encodeURIComponent(row.name) + '/' + row.version, { redirect: 'error' })
        if (!response.ok) throw Error()
        const resolved = await response.json()
        if (resolved.name !== row.name || resolved.version !== row.version || resolved.dist?.integrity !== row.integrity) throw Error()
        result.stdio.push({ id, name: row.name, version: row.version, integrity: row.integrity })
      }
    } catch { result.held.push({ id, reason: 'unable-to-verify-fixed-version' }) }
  }
  const counts = new Map()
  for (const row of result.github) counts.set(row.qualityDigest, (counts.get(row.qualityDigest) ?? 0) + 1)
  for (const row of result.github) {
    if (!row.qualityDigest || counts.get(row.qualityDigest) !== 1) result.held.push({ id: row.id, reason: 'duplicate-or-missing-content' })
  }
  return result
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { ok, entries } = await loadAndValidateMarketplace(root)
  if (!ok) throw new Error('Invalid catalog')
  const plan = JSON.parse(await fs.readFile(process.argv[2] ?? '.tmp/discovery/version-review.json', 'utf8'))
  const result = await verifyCandidates(entries, plan, github, fetch)
  const dir = path.join(root, '.tmp/discovery')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'quality-candidates.json'), JSON.stringify(result, null, 2) + '\n')
  await fs.writeFile(path.join(dir, 'rehearsal-metrics.json'), JSON.stringify(await collectMetrics(entries, github), null, 2) + '\n')
  console.log({ github: result.github.length, stdio: result.stdio.length, held: result.held })
  if (result.held.length) process.exitCode = 1
}
