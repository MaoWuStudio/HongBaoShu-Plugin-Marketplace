// SPDX-License-Identifier: MPL-2.0
import { blockedSource } from './moderation.mjs'

export function compareCatalogs(previous, next, ledger) {
  const ids = new Set(next.map(row => row.id))
  if (ids.size !== next.length || previous.some(row => typeof row.id !== 'string')) throw new Error('Invalid catalog comparison')
  const allowed = previous.filter(row => !ledger.rules.some(rule =>
    (rule.id === row.id && rule.action !== 'HOLD') || blockedSource(rule, row.source)))
  const missing = allowed.filter(row => !ids.has(row.id)).map(row => row.id)
  return { previous: previous.length, current: next.length, restricted: previous.length - allowed.length,
    missing, fraction: allowed.length ? missing.length / allowed.length : 0 }
}

export function checkPublication(previous, next, ledger, limit = 20, confirm = false) {
  if (!Number.isFinite(limit) || limit < 0 || limit > 100) throw new Error('Invalid HBS_MAX_DROP_PERCENT')
  const result = compareCatalogs(previous, next, ledger)
  if (!confirm && (result.fraction === 1 || result.fraction * 100 > limit)) {
    throw new Error('Unexplained catalog removals: ' + result.missing.length + '. Previous distribution retained.')
  }
  return result
}

export function summarizeHealth({ review, pulls, runs, now = Date.now() }) {
  const live = pulls.filter(pr => !pr.draft && pr.number !== 1 && pr.base?.ref === 'main'
    && pr.head?.ref !== 'codex/dot-review-test')
  const pending = live.map(pr => ({ number: pr.number, hours: Math.floor((now - Date.parse(pr.created_at)) / 3600000) }))
  const alerts = []
  const failures = {}
  for (const [workflow, history] of Object.entries(runs)) {
    if (!Array.isArray(history)) { alerts.push('history-unavailable:' + workflow); continue }
    let count = 0
    for (const run of history) {
      if (run.conclusion === 'skipped') continue
      if (run.conclusion === 'success') break
      if (run.conclusion) count++
    }
    failures[workflow] = count
    if (count >= 2) alerts.push('repeated-failures:' + workflow)
    else if (count) alerts.push('failed:' + workflow)
  }
  if (pending.some(item => item.hours >= 24)) alerts.push('review-backlog')
  if (!review) alerts.push('discovery-incomplete')
  if (review?.errors.length) alerts.push('scan-errors')
  const held = {}
  for (const item of review?.held ?? []) held[item.reason] = (held[item.reason] ?? 0) + 1
  if (held['quality:similar-batch'] || held['quality:duplicate-content']) alerts.push('similar-submissions')
  if (Object.keys(held).some(reason => /identity|transferred/u.test(reason))) alerts.push('source-changed')
  return { schemaVersion: 1, observedAt: new Date(now).toISOString(), alerts, pending, failures, held,
    candidates: review?.candidates.length ?? 0, scanErrors: review?.errors.length ?? 0 }
}
