// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireReleasePins } from './release-pins.mjs'
import { createDeterministicZipFromDirectory } from './zip.mjs'

export const statePath = 'moderation/revocations.v1.json'
export const emptyState = () => ({ schemaVersion: 1, serial: 0, rules: [], processed: [] })
const automated = ['HOLD', 'SUSPEND', 'REVOKE']
const manual = ['BLOCK', 'UNBLOCK', 'RESTORE']
const idPattern = /^[a-z0-9][a-z0-9-]{1,62}$/u
const positive = value => Number.isSafeInteger(value) && value > 0
function check(condition, reason) {
  if (!condition) throw new Error(reason)
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
}

export function targetOf({ id, packageIds, source }) {
  return createHash('sha256').update(JSON.stringify(canonical([id, packageIds, source]))).digest('hex')
}

export function validateState(data) {
  check(data?.schemaVersion === 1 && Array.isArray(data.rules) && Array.isArray(data.processed)
    && data.processed.every(key => typeof key === 'string' && /^(?:issue|manual)-[1-9]\d*$/u.test(key))
    && data.serial === data.processed.length && new Set(data.processed).size === data.serial, 'Invalid moderation history')
  const ids = new Set()
  for (const rule of data.rules) {
    check(typeof rule?.id === 'string' && idPattern.test(rule.id) && !ids.has(rule.id)
      && ['HOLD', 'SUSPEND', 'REVOKE', 'BLOCK'].includes(rule.action)
      && typeof rule.revoked === 'boolean' && (rule.action !== 'REVOKE' || rule.revoked)
      && (!rule.revoked || ['REVOKE', 'BLOCK', 'SUSPEND'].includes(rule.action))
      && positive(rule.issue) && positive(rule.actor) && data.processed.includes(rule.receipt)
      && Array.isArray(rule.packageIds) && rule.packageIds.length && rule.packageIds.every(id => typeof id === 'string' && id)
      && rule.source && rule.source.kind !== 'hosted-plugin' && rule.target === targetOf(rule), 'Invalid moderation rule')
    requireReleasePins([rule])
    ids.add(rule.id)
  }
  return data
}

export async function loadModeration(root) {
  try {
    return validateState(JSON.parse(await fs.readFile(path.join(root, statePath), 'utf8')))
  } catch (error) {
    // Detached fixtures and older catalogs may predate moderation. Production must have the ledger.
    if (error.code === 'ENOENT' && path.resolve(root) !== path.resolve(fileURLToPath(new URL('../..', import.meta.url)))) return emptyState()
    throw error
  }
}

export function blockedSource(rule, source) {
  return rule.action === 'BLOCK' && rule.source.kind === source?.kind && (
    source.kind === 'github' ? rule.source.repository.toLowerCase() === source.repository.toLowerCase()
      : source.kind === 'mcp-stdio' ? rule.source.serverKey === source.serverKey
        : rule.source.url === source.url)
}

export function restrictCatalog(entries, state) {
  return entries.filter(entry => !state.rules.some(rule =>
    (entry.id === rule.id && rule.action !== 'HOLD') || blockedSource(rule, entry.source)))
}

export async function resolvedEntry(entry, root, baseUrl) {
  if (entry.source.kind !== 'hosted-plugin') return entry
  const zip = await createDeterministicZipFromDirectory(path.resolve(root, entry.source.directory))
  return { ...entry, source: { kind: 'zip', url: baseUrl + '/packages/' + entry.id + '.zip', sha256: zip.sha256 } }
}

export function parseCommand(body, isManual = false) {
  const match = typeof body === 'string' && /^HBS-([A-Z]+) ([a-z0-9][a-z0-9-]{1,62}) ([0-9a-f]{64})$/u.exec(body.trim())
  check(match && (isManual ? manual : [...automated, 'RESOLVE']).includes(match[1]), 'Unsupported moderation decision')
  return { action: match[1], id: match[2], target: match[3] }
}

// Only a fresh, unedited comment from the configured account, on an open report.
// Never interpret untrusted prose as a command. A PR is not an issue here.
export function decisionFromComment({ event, issue, comment, reviewer }) {
  const { id: commentId, body, user } = event.comment
  check(event.action === 'created' && positive(reviewer) && positive(commentId)
    && user?.id === reviewer && comment.user?.id === reviewer && comment.user.type === 'User'
    && event.sender?.id === reviewer && comment.id === commentId && comment.body === body
    && comment.created_at && comment.updated_at === comment.created_at
    && positive(issue.number) && event.issue.number === issue.number && !event.issue.pull_request
    && comment.issue_url === issue.url && issue.url && !issue.pull_request && issue.state === 'open'
    && issue.labels?.some(label => label.name === 'report'), 'Not a verified report comment')
  const command = parseCommand(body)
  const ids = [...(issue.body ?? '').matchAll(/^### Plugin ID\r?\n\s*([a-z0-9-]+)\s*$/gmu)]
  check(ids.length === 1 && ids[0][1] === command.id, 'Report target mismatch')
  return { ...command, issue: issue.number, receipt: 'issue-' + commentId, actor: reviewer }
}

export function transition(state, decision, entry) {
  validateState(state)
  const { action, id, target, actor, issue, receipt } = decision
  check(positive(actor) && positive(issue) && idPattern.test(id) && !state.processed.includes(receipt), 'Invalid or replayed decision')
  const prior = state.rules.find(rule => rule.id === id)
  check((prior?.target ?? (entry && targetOf(entry))) === target && (prior || entry?.id === id), 'Outdated moderation target')
  const source = prior ?? entry
  requireReleasePins([source])
  const next = { ...state, serial: state.serial + 1, processed: [...state.processed, receipt],
    rules: state.rules.filter(rule => rule.id !== id) }
  if (action === 'RESTORE') {
    check(prior && prior.action !== 'BLOCK', 'Unblock first or no active rule')
  } else {
    if (action === 'UNBLOCK') check(prior?.action === 'BLOCK', 'Not blocked')
    else if (action === 'BLOCK') check(prior?.action !== 'BLOCK', 'Already blocked')
    else {
      check(automated.includes(action) && prior?.action !== 'BLOCK'
        && (!prior || automated.indexOf(action) > automated.indexOf(prior.action))
        && (!prior?.revoked || action === 'REVOKE'), 'Automation cannot reverse or repeat an action')
    }
    next.rules.push({ id, target, actor, issue, receipt, action: action === 'UNBLOCK' ? 'SUSPEND' : action,
      revoked: action === 'REVOKE' || Boolean(prior?.revoked), source: source.source, packageIds: source.packageIds })
  }
  return validateState(next)
}
