// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import { validateCatalogEntry } from './schema.mjs'
import { inspectCandidate, isGlobalScanError } from './discovery.mjs'
import { blockedSource, loadModeration } from './moderation.mjs'
import { publisherStatus } from './publishers.mjs'

export const MARKET = 'MaoWuStudio/HongBaoShu-Plugin-Marketplace'
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const digest = value => createHash('sha256').update(value).digest('hex')
const categories = new Map([
  ['应用', 'workbench-apps'], ['主题', 'appearance-themes'], ['皮肤', 'appearance-themes'],
  ['语言包', 'appearance-themes'], ['提示词', 'prompts-personas'], ['渠道适配', 'channels-automation'],
])

function newEntry(item) {
  const { packageId: id, repository, listing } = item
  const { name, description, capabilities } = listing
  if (!Array.isArray(capabilities) || !capabilities.length) throw new Error('missing-capabilities')
  if (!listing.authMode && capabilities.some(tag => ['MCP', '渠道适配'].includes(tag))) {
    throw new Error('missing-auth-mode')
  }
  const authMode = listing.authMode ?? 'none'
  const url = 'https://github.com/' + repository
  const summary = listing.summary ?? description
  // Construct from selected fields only. Upstream cannot request featured
  // placement, choose an install URL or claim another package's aliases.
  return {
    schemaVersion: 1, id, name, summary, description,
    category: listing.category ?? categories.get(capabilities.find(tag => categories.has(tag))) ?? 'productivity-collab',
    capabilities, authMode, authBadge: listing.authBadge ?? authMode,
    author: repository.split('/')[0], homepageUrl: url, repositoryUrl: url,
    source: { kind: 'github', repository, ref: item.source.ref },
    packageIds: [id], iconGlyph: 'github', iconAccent: '#32649D',
    i18n: { 'en-US': { name, summary, description } },
  }
}

async function proposal(item, entries, root) {
  const isNew = item.kind === 'new'
  const id = isNew ? item.packageId : item.entryId
  const previous = entries.find(e => e.id === id)
  if (!['new', 'update', 'baseline'].includes(item.kind)
    || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}$/u.test(id)
    || !positive(item.repositoryId) || !positive(item.ownerId)
    || typeof item.repository !== 'string' || !/^[\w-]+\/[\w.-]+$/u.test(item.repository)
    || /\/\.{1,2}$/u.test(item.repository) || item.source?.kind !== 'github'
    || item.source.repository.toLowerCase() !== item.repository || !sha(item.source.ref)) throw new Error('invalid-target')
  if (!sha(item.manifestSha) || typeof item.githubIdentity !== 'string'
    || !/^[a-f0-9]{64}$/u.test(item.githubIdentity)) throw new Error('invalid-target')
  const publisher = publisherStatus(id, item)
  if (publisher === 'changed') throw new Error('invalid-target')
  if (isNew) {
    if (entries.some(e => [e.id, ...e.packageIds].some(p => p.toLowerCase() === id)
      || e.source.repository?.toLowerCase() === item.repository)) throw new Error('duplicate-or-missing-manifest')
  } else {
    const source = previous?.source
    const pin = source?.ref?.toLowerCase()
    if (source?.kind !== 'github' || source.repository.toLowerCase() !== item.repository
      || !previous.packageIds.some(alias => alias.toLowerCase() === item.packageId?.toLowerCase())
      || (previous.githubIdentity && previous.githubIdentity !== item.githubIdentity)
      || (item.kind === 'update' ? !sha(pin) || item.previousSha !== pin : sha(pin) || item.previousSha !== null)
      || item.source.ref === pin) throw new Error('base-changed')
  }
  const entry = isNew ? newEntry(item) : { ...previous, source: { ...previous.source, ref: item.source.ref } }
  entry.githubIdentity = item.githubIdentity
  if (item.qualityDigest) entry.qualityDigest = item.qualityDigest
  else delete entry.qualityDigest
  if ((await validateCatalogEntry(entry, { expectedFileId: id, repoRoot: root })).length) {
    throw new Error('invalid-listing')
  }
  const content = JSON.stringify(entry, null, 2) + '\n'
  const blob = createHash('sha1').update('blob ' + Buffer.byteLength(content) + '\0').update(content).digest('hex')
  const prefix = 'codex/market/' + id + '/'
  const fingerprint = digest(JSON.stringify([item.repositoryId, item.ownerId, previous ?? null, blob]))
  const target = entry.source.ref
  const branch = prefix + target + '-' + fingerprint
  const title = (isNew ? 'Add ' : item.kind === 'baseline' ? 'Pin ' : 'Update ') + id + ' @ ' + target.slice(0, 12)
  const body = [
    'Automated HBS submission. Requires independent source and distribution review.',
    '', '- Entry: `' + id + '` (' + item.kind + ')',
    '- Repository ID: ' + item.repositoryId + ' · Owner ID: ' + item.ownerId,
    publisher === 'community' ? '- Community submission. Check publisher identity.'
      : '- Publisher identity previously verified. Code review still required for this revision.',
    ...(item.skippedDocumentationLink ? ['- Excluded documentation alias: CLAUDE.md → AGENTS.md.'] : []),
    '- Source: https://github.com/' + item.repository + '/tree/' + target,
    item.previousSha && previous?.githubIdentity ? '- Previous pin: `' + item.previousSha + '`' : '- Full initial review required.',
    '', 'Verify actual permissions, authentication, content policy and source before approval.',
  ].join('\n')
  return { id, target, prefix, branch, title, body, blob, content, path: 'entries/' + id + '.json', isNew }
}

// A formal approval must name both immutable revisions. Comments on an issue,
// labels and the editable PR description never count as a review.
function greenReview(reviews, reviewerId, head, target, admins) {
  if (!positive(reviewerId) || !sha(head) || !sha(target)) return false
  const decisions = new Map()
  for (const review of reviews) {
    if (!positive(review.user?.id)) continue
    if (review.user.id === reviewerId || (admins.has(review.user.id)
      && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state))) {
      decisions.set(review.user.id, review)
    }
  }
  if ([...decisions.values()].some(review => review.state === 'CHANGES_REQUESTED')) return false
  const last = decisions.get(reviewerId)
  return last?.state === 'APPROVED' && last.commit_id === head
    && last.body?.trim().split(/\r?\n/u).at(-1) === 'HBS-GREEN ' + target
}

function samePR(pr, plan, botId) {
  return pr.user?.id === botId && pr.user.type === 'Bot' && pr.head?.ref === plan.branch
    && pr.head.repo?.full_name === MARKET && pr.base?.ref === 'main' && pr.base.repo?.full_name === MARKET
}

async function tryMerge(api, number, plan, settings, main) {
  const { botId, reviewerId } = settings
  const initial = await api.pull(number)
  const head = initial.head?.sha
  const ready = pr => samePR(pr, plan, botId) && pr.number === number && pr.state === 'open'
    && pr.draft === false && pr.merged === false && pr.head.sha === head && pr.base.sha === main
    && pr.commits === 1 && pr.changed_files === 1 && pr.mergeable === true && pr.mergeable_state === 'clean'
  if (!sha(head) || !ready(initial)) return 'not-ready'
  const files = await api.files(number)
  const file = files[0]
  if (files.length !== 1 || file.filename !== plan.path || file.sha !== plan.blob
    || file.status !== (plan.isNew ? 'added' : 'modified')) return 'diff-mismatch'
  if (!await api.passed(number, head, plan.branch)) return 'checks-pending'
  const latest = await api.pull(number)
  if (!ready(latest)) return 'not-ready'
  const admins = await api.admins()
  const reviews = await api.reviews(number)
  const feedback = reviews.filter(r => r.state === 'CHANGES_REQUESTED'
    && r.user?.id !== reviewerId && !admins.has(r.user?.id))
  if (feedback.length) console.warn(`PR #${number}: ${feedback.length} advisory change request(s) from community reviewers`)
  if (!greenReview(reviews, reviewerId, head, plan.target, admins)) return 'awaiting-green'
  if (await api.main() !== main) return 'main-changed'
  return api.merge(number, head)
}

async function sameIdentity(item, read) {
  const repo = await read('repos/' + item.repository)
  return repo?.id === item.repositoryId && repo.owner?.id === item.ownerId
    && repo.full_name.toLowerCase() === item.repository && repo.visibility === 'public'
    && repo.private === false && repo.archived === false && repo.disabled === false
    && (item.kind !== 'new' || (repo.fork === false && repo.topics.includes('hbs-plugin')))
}

async function processCandidate(item, state) {
  const { api, entries, root, settings, open, read } = state
  let plan = await proposal(item, entries, root)
  const existing = open.filter(pr => pr.head?.repo?.full_name === MARKET && pr.head.ref.startsWith(plan.prefix))
  if (existing.length > 1) return 'conflicting-prs'
  const pr = existing[0]
  if (pr) {
    if (!settings.merge || pr.draft || pr.user?.id !== settings.botId) return 'pending'
    if (!await sameIdentity(item, read)) return 'identity-or-base-changed'
    if (pr.head.ref !== plan.branch) {
      // Keep a pending version immutable if upstream advanced during review.
      const pinned = pr.head.ref.slice(plan.prefix.length).split('-')[0]
      if (!sha(pinned) || pinned === plan.target) return 'identity-or-base-changed'
      const source = { ...item.source, ref: pinned }
      const previous = plan.isNew ? undefined : entries.find(entry => entry.id === plan.id)
      const frozen = await inspectCandidate(read, item, source, previous)
      if (frozen.reason || (plan.isNew && frozen.packageId !== plan.id)) return 'held'
      plan = await proposal({ ...item, ...frozen, source }, entries, root)
    }
    if (!samePR(pr, plan, settings.botId)) return 'identity-or-base-changed'
    return tryMerge(api, pr.number, plan, settings, state.main)
  }
  if (!settings.submit) return 'disabled'
  if (await api.hasHistory(plan.branch)) return 'already-submitted'
  if (!await sameIdentity(item, read)) return 'identity-or-base-changed'
  if (await api.main() !== state.main) return 'main-changed'
  await api.submit(plan, state.main)
  return 'submitted'
}

export async function reconcile({ review, entries, root, read, api, settings }) {
  if (!settings.submit && !settings.merge) return []
  if (!positive(settings.botId) || (settings.merge && (!positive(settings.reviewerId)
    || settings.reviewerId === settings.botId))) throw new Error('Invalid automation identities')
  if (!sha(settings.base) || review?.schemaVersion !== 1 || !Array.isArray(review.candidates)
    || !Array.isArray(review.held) || !Array.isArray(review.errors)
    || review.errors.some(isGlobalScanError)) throw new Error('Incomplete scan')
  const { rules } = await loadModeration(root)
  const failed = new Set(review.errors.map(error => error.repository.toLowerCase()))
  if (await api.main() !== settings.base) throw new Error('Outdated scan')
  const state = { entries, root, read, settings, api, open: await api.open(), main: settings.base }
  const seen = new Set()
  const results = []
  for (const item of review.candidates) {
    const id = item.entryId ?? item.packageId
    if (rules.some(rule => rule.id === id || blockedSource(rule, item.source))) {
      results.push({ id, status: 'moderated' })
      continue
    }
    if (failed.has(item.repository?.toLowerCase())) {
      results.push({ id, status: 'scan-error' })
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    try {
      const result = await processCandidate(item, state)
      if (result?.merged === true && sha(result.sha)) {
        state.main = result.sha
        results.push({ id, status: 'merged', sha: result.sha })
      } else if (typeof result === 'string') {
        results.push({ id, status: result })
      } else throw new Error('Unexpected merge response')
    } catch (error) {
      const reason = ['missing-capabilities', 'missing-auth-mode', 'invalid-listing', 'duplicate-or-missing-manifest',
        'base-changed', 'invalid-target'].includes(error.message) ? error.message : 'error'
      results.push({ id, status: reason })
    }
  }
  return results
}
