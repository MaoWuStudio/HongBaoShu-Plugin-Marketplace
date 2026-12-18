// SPDX-License-Identifier: MPL-2.0
import { needsPolicyReview } from './content-policy.mjs'

export function repositoryOf(entry) {
  let name
  if (entry.source.kind === 'github') {
    name = entry.source.repository
  } else if (entry.source.kind === 'mcp-stdio' || entry.source.kind === 'mcp-http') {
    // A service documentation domain or a package mirror carries no GitHub signal.
    name = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/?$/iu.exec(entry.repositoryUrl)?.[1]
  }
  if (!name || !/^[\w-]+\/[\w.-]+$/u.test(name) || /\/\.{1,2}$/u.test(name)) return null
  return name.toLowerCase()
}

function saturation(count, half) {
  const root = Math.sqrt(count)
  return root / (root + Math.sqrt(half))
}

function score(entry, repo, now) {
  const pushed = Date.parse(repo.pushedAt)
  if (!Number.isFinite(pushed) || pushed > now
    || ![repo.stars, repo.forks].every(n => Number.isSafeInteger(n) && n >= 0)) return null

  // The two signals reach half their weight at 256 stars and 32 forks.
  const interest = 35 * saturation(repo.stars, 256) + 15 * saturation(repo.forks, 32)
  const days = (now - pushed) / 86_400_000
  const maintenance = 30 * 2 ** (-days / 120)
  const completeness = 5 * [
    entry.examplePrompts?.length, entry.includedItems?.length,
    entry.prerequisiteNote?.trim(), entry.highlightedTools?.length,
  ].filter(Boolean).length
  return Math.round(100 * (interest + maintenance + completeness)) / 100
}

// Only catalog entries can join the ranking. Never consume a candidate, author
// score, review status or a curated flag as a ranking signal.
export function rankHot(entries, snapshot) {
  const now = Date.parse(snapshot?.observedAt)
  if (snapshot?.schemaVersion !== 1 || !Number.isFinite(now) || !Array.isArray(snapshot.repositories)) {
    throw new Error('Invalid marketplace metrics snapshot')
  }
  const byName = new Map(snapshot.repositories.map(repo => [repo.repository, repo]))
  const rows = []
  for (const entry of entries) {
    const repository = repositoryOf(entry)
    const repo = repository && byName.get(repository)
    if (!repo || needsPolicyReview(entry)) continue
    const points = score(entry, repo, now)
    if (points === null) continue
    rows.push({ id: entry.id, repository, score: points })
  }
  rows.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, 'en'))

  return { schemaVersion: 1, observedAt: new Date(now).toISOString(), entries: rows }
}
