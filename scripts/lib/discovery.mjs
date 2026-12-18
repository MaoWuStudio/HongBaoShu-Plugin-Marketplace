// SPDX-License-Identifier: MPL-2.0
import { checkPluginText, needsPolicyReview, POLICY_HOLD } from './content-policy.mjs'
import { repositoryOf } from './hot.mjs'
import { assessQuality, isolateCopies } from './quality.mjs'
import { inspectManifest } from './plugin-review.mjs'
import { resolveLayout } from './marketplace-layout.mjs'
import { publisherStatus } from './publishers.mjs'

const COMMIT = /^[a-f0-9]{40}$/u
const isId = value => Number.isSafeInteger(value) && value > 0
const repoName = value => typeof value === 'string' && /^[\w-]+\/[\w.-]+$/u.test(value)
  && !/\/\.{1,2}$/u.test(value) ? value.toLowerCase() : null
const isoSeconds = time => new Date(time * 1000).toISOString().replace('.000Z', 'Z')

// Only errors isolated to one identified repository may be skipped. Incomplete
// topic enumeration can hide competing submissions and must stop the batch.
export function isGlobalScanError(error) {
  return !repoName(error?.repository) || !['metadata', 'revision', 'content'].includes(error.stage)
}

async function discoverTopics(read, now) {
  const repos = new Map()
  async function search(start, end) {
    const range = start === null ? '' : ` created:${isoSeconds(start)}..${isoSeconds(end)}`
    const query = encodeURIComponent('topic:hbs-plugin is:public archived:false fork:true' + range)
    let total
    const seen = new Set()
    for (let page = 1; ; page++) {
      const result = await read(`search/repositories?q=${query}&per_page=100&page=${page}`)
      if (result?.incomplete_results !== false || !Array.isArray(result.items)
        || !Number.isSafeInteger(result.total_count) || result.total_count < 0) {
        throw new Error('Incomplete GitHub topic search')
      }
      total ??= result.total_count
      if (total > 1000) {
        // GitHub limits each query to 1000 matches. Split into disjoint seconds.
        const from = start ?? 0
        if (from >= end) throw new Error('GitHub topic search window cannot be fully enumerated')
        const mid = Math.floor((from + end) / 2)
        await search(from, mid)
        await search(mid + 1, end)
        return
      }
      if (result.total_count !== total) throw new Error('Topic search changed during pagination')
      for (const item of result.items) {
        const name = repoName(item.full_name)
        if (!name || !isId(item.id)) throw new Error('Invalid GitHub topic search item')
        seen.add(item.id)
        if (item.private === false && !item.archived && !item.disabled) repos.set(name, item)
      }
      if (100 * page >= total) break
    }
    if (seen.size !== total) throw new Error('GitHub topic search returned missing or duplicate results')
  }
  await search(null, Math.floor(now / 1000))
  return repos
}

// Request multiple immutable blobs in one read. The query only interpolates
// generated indexes and validated hexadecimal Git IDs, never file paths or text.
async function readTexts(read, identity, files) {
  const [owner, name] = identity.repository.split('/')
  const fields = files.map((file, i) =>
    `b${i}:object(oid:"${file.sha}"){... on Blob {oid isBinary isTruncated text}}`)
  const query = `query($owner:String!, $name:String!){
    repository(owner:$owner,name:$name){databaseId isPrivate ${fields.join(' ')}}
  }`
  const result = await read('graphql', { query, owner, name })
  const repo = result.data?.repository
  if (result.errors?.length || repo?.databaseId !== identity.repositoryId || repo.isPrivate !== false) {
    throw new Error('Incomplete repository response')
  }
  return files.map((file, i) => {
    const blob = repo['b' + i]
    if (blob?.oid !== file.sha || blob.isBinary !== false || blob.isTruncated !== false ||
      typeof blob.text !== 'string') return null
    return blob.text
  })
}

// Never check out or execute upstream code. These are early policy checks,
// not a substitute for a review of the actual distribution.
export async function inspectCandidate(read, identity, source, previous) {
  const publisher = publisherStatus(previous?.id, identity)
  if (publisher === 'changed') return { reason: 'publisher-identity-changed' }
  const tree = await read(`repos/${identity.repository}/git/trees/${source.ref}?recursive=1`)
  if (!Array.isArray(tree.tree) || tree.truncated !== false) return { reason: 'incomplete-tree' }
  const prefix = source.subdirectory ? source.subdirectory.replace(/\/+$/u, '') + '/' : ''
  const files = new Map()
  let docLink
  for (const file of tree.tree) {
    if (!file.path.startsWith(prefix) || file.type === 'tree') continue
    if (previous && publisher !== 'community' && !prefix && file.path === 'CLAUDE.md'
      && file.type === 'blob' && file.mode === '120000' && COMMIT.test(file.sha)) {
      docLink = file
      continue
    }
    if (file.type !== 'blob' || !['100644', '100755'].includes(file.mode)
      || typeof file.sha !== 'string' || !COMMIT.test(file.sha)) return { reason: 'non-regular-source' }
    if (needsPolicyReview(file.path)) return { reason: POLICY_HOLD, blob: file.sha }
    files.set(file.path.slice(prefix.length), file)
  }
  if (!files.size) return { reason: 'missing-plugin-path' }
  const documents = new Map()
  const checked = new Set()
  if (docLink) {
    // Fetch the link blob by Git ID, never via a path that resolves the link.
    // The desktop skips this alias. Its regular target is independently scanned.
    const [target] = await readTexts(read, identity, [docLink])
    if (target !== 'AGENTS.md' || !files.has('AGENTS.md')) return { reason: 'non-regular-source' }
    checked.add(docLink.sha)
  }
  async function inspect(names) {
    const unique = new Map()
    for (const name of names) {
      const file = files.get(name)
      if (!checked.has(file.sha)) unique.set(file.sha, file)
    }
    const pending = [...unique.values()]
    const batchSize = 25
    for (let i = 0; i < pending.length; i += batchSize) {
      const batch = pending.slice(i, i + batchSize)
      const texts = await readTexts(read, identity, batch)
      for (const [index, text] of texts.entries()) {
        const sha = batch[index].sha
        if (text === null) return { reason: 'unverified-source', blob: sha }
        if (checkPluginText(text)) return { reason: POLICY_HOLD, blob: sha }
        documents.set(sha, text)
        checked.add(sha)
      }
    }
  }

  // Inspect common text assets plus every manifest reference regardless of
  // filename or extension. A missing/unreadable reference blocks the candidate.
  const textFiles = [...files.keys()].filter(name =>
    /\.(?:md|mdx|mdc|markdown|txt|text|prompt|json|jsonl|ya?ml|toml|xml|html?|jinja2?|tmpl|hbs|js|cjs|mjs|ts|py)$/iu.test(name))
  const problem = await inspect(textFiles)
  if (problem) return problem
  const json = name => JSON.parse(documents.get(files.get(name).sha).replace(/^\uFEFF/u, ''))
  let resolved, metadata
  try {
    resolved = resolveLayout(files, previous, identity, json)
    if (resolved.reason) return resolved
    const metadataPath = resolved.prefix + 'hbs-marketplace.json'
    metadata = files.has(metadataPath) ? json(metadataPath) : {}
  } catch (error) {
    if (error instanceof SyntaxError) return { reason: 'invalid-json' }
    throw error
  }
  const result = inspectManifest({ ...resolved, identity, previous, metadata })
  if (result.reason) return result
  const unresolved = await inspect([...result.references].map(name => resolved.prefix + name))
  if (unresolved) return unresolved
  const contents = new Map([...resolved.files].filter(([, file]) => documents.has(file.sha))
    .map(([name, file]) => [name, documents.get(file.sha)]))
  const quality = assessQuality(resolved.manifest, contents, result.references)
  if (quality.reason) return quality
  return {
    ...result.info, ...quality, checkedBlobs: checked.size, publisher,
    manifestPath: prefix + resolved.prefix + resolved.path,
    ...(docLink ? { skippedDocumentationLink: 'CLAUDE.md' } : {}),
  }
}

export async function scanMarketplace(entries, read, now = Date.now()) {
  const observedAt = new Date(now).toISOString()
  const metrics = { schemaVersion: 1, observedAt, repositories: [] }
  const review = { schemaVersion: 1, observedAt, candidates: [], held: [], errors: [] }
  const known = new Map()
  const packageIds = new Set()
  for (const entry of entries) {
    for (const id of [entry.id, ...entry.packageIds]) packageIds.add(id.toLowerCase())
    const name = repositoryOf(entry)
    if (!name) continue
    if (!known.has(name)) known.set(name, [])
    known.get(name).push(entry)
  }

  let topics = new Map()
  try {
    topics = await discoverTopics(read, now)
  } catch {
    // Keep independent observations useful, but never report an incomplete search as empty.
    review.errors.push({ stage: 'topic-search' })
  }
  const incoming = []
  for (const repository of [...new Set([...known.keys(), ...topics.keys()])].sort()) {
    const base = 'repos/' + repository
    const listed = known.get(repository) ?? []
    let stage = 'metadata'
    try {
      const repo = await read(base)
      if (repoName(repo.full_name) !== repository || !isId(repo.id) || !isId(repo.owner?.id)
        || repo.private !== false || repo.archived !== false || repo.disabled !== false
        || repo.visibility !== 'public') {
        review.held.push({ repository, reason: 'unavailable-or-transferred' })
        continue
      }
      const identity = { repository, repositoryId: repo.id, ownerId: repo.owner.id }
      if (needsPolicyReview([repository, repo.description, repo.topics])) {
        review.held.push({ ...identity, reason: POLICY_HOLD })
        continue
      }
      if (listed.length) {
        metrics.repositories.push({
          repository, stars: repo.stargazers_count, forks: repo.forks_count, pushedAt: repo.pushed_at,
        })
        if (!listed.some(entry => entry.source.kind === 'github')) continue
      } else {
        const match = topics.get(repository)
        if (match.id !== repo.id || match.owner?.id !== repo.owner.id || !repo.topics?.includes('hbs-plugin')) {
          review.held.push({ ...identity, reason: 'identity-or-topic-changed' })
          continue
        }
      }
      stage = 'revision'
      const { sha: head } = await read(`${base}/commits/HEAD`)
      if (typeof head !== 'string' || !COMMIT.test(head)) throw new Error('Missing commit SHA')
      stage = 'content'
      if (listed.length) {
        for (const entry of listed) {
          if (entry.source.kind !== 'github') continue
          if (publisherStatus(entry.id, identity) === 'changed') {
            review.held.push({ ...identity, entryId: entry.id, reason: 'publisher-identity-changed' })
            continue
          }
          const ref = entry.source.ref?.toLowerCase()
          if (head === ref) continue
          const previousSha = COMMIT.test(ref) ? ref : null
          const source = { ...entry.source, ref: head }
          const result = await inspectCandidate(read, identity, source, entry)
          const item = { ...identity, entryId: entry.id, previousSha, source, ...result }
          if (result.reason) review.held.push(item)
          else review.candidates.push({ ...item, kind: previousSha ? 'update' : 'baseline' })
        }
        continue
      }
      const target = { ...identity, source: { kind: 'github', repository, ref: head } }
      const result = await inspectCandidate(read, identity, target.source)
      if (result.reason) {
        review.held.push({ ...target, ...result })
      } else if (repo.fork || packageIds.has(result.packageId)) {
        review.held.push({ ...target, ...result, reason: repo.fork ? 'fork' : 'existing-package-id' })
      } else {
        incoming.push({ ...target, ...result, kind: 'new' })
      }
    } catch {
      // Never include untrusted response bodies, commands or credentials in the artifact.
      review.errors.push({ repository, stage })
    }
  }

  // Hold both claimants on a collision, regardless of discovery order.
  const claimed = new Set()
  const conflicts = new Set()
  for (const item of incoming) {
    if (claimed.has(item.packageId)) conflicts.add(item.packageId)
    claimed.add(item.packageId)
  }
  for (const item of incoming) {
    if (conflicts.has(item.packageId)) review.held.push({ ...item, reason: 'duplicate-package-id' })
    else review.candidates.push(item)
  }
  isolateCopies(review, entries)
  const excluded = new Set([...review.held, ...review.errors].map(item => item.repository))
  metrics.repositories = metrics.repositories.filter(repo => !excluded.has(repo.repository))
  return { metrics, review }
}
