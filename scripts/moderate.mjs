// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MARKET } from './lib/submissions.mjs'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { decisionFromComment, loadModeration, parseCommand, resolvedEntry, statePath, targetOf, transition } from './lib/moderation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const apiUrl = 'https://api.github.com/repos/' + MARKET + '/'
const sha = value => /^[a-f0-9]{40}$/u.test(value ?? '')
function assert(ok, message) { if (!ok) throw new Error(message) }

export async function moderate(env, event, api, workspace = root) {
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch'
  const reviewer = Number(env.HBS_REVIEWER_ID)
  assert(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === MARKET && env.GITHUB_REF === 'refs/heads/main'
    && env.GITHUB_WORKFLOW_REF === MARKET + '/.github/workflows/moderation.yml@refs/heads/main'
    && (manual || env.GITHUB_EVENT_NAME === 'issue_comment')
    && env.HBS_MODERATION === 'true' && sha(env.GITHUB_SHA)
    && event.repository?.full_name === MARKET && event.repository.id === 1479064779 && event.repository.owner?.id === 369803196
    && event.repository.private === false && event.repository.default_branch === 'main'
    && Number.isSafeInteger(reviewer) && reviewer > 0 && env.GITHUB_RUN_ATTEMPT === '1', 'Moderation disabled or untrusted event')

  let decision
  if (manual) {
    // Never allow the shared automated identity to unilaterally undo an emergency decision.
    assert(event.sender?.id !== reviewer && event.sender?.type === 'User' && event.sender?.login === env.GITHUB_ACTOR
      && event.sender.id === Number(env.GITHUB_ACTOR_ID) && /^[\w-]+$/u.test(env.GITHUB_ACTOR), 'Independent operator required')
    const role = await api('collaborators/' + env.GITHUB_ACTOR + '/permission')
    assert(role.permission === 'admin' && role.user?.id === event.sender.id, 'Administrator required')
    decision = { ...parseCommand(event.inputs.command, true), issue: Number(event.inputs.issue),
      actor: event.sender.id, receipt: 'manual-' + env.GITHUB_RUN_ID }
    assert(Number.isSafeInteger(decision.issue) && decision.issue > 0, 'Invalid case')
    const issue = await api('issues/' + decision.issue)
    assert(issue.number === decision.issue && !issue.pull_request && issue.labels?.some(label =>
      ['report', 'appeal'].includes(label.name)), 'Review the report or appeal first')
  } else {
    assert(event.comment?.user?.id === reviewer && event.sender?.id === reviewer && !event.issue?.pull_request
      && Number.isSafeInteger(event.issue?.number) && Number.isSafeInteger(event.comment?.id), 'Not a reviewer comment')
    const issue = await api('issues/' + event.issue.number)
    const comment = await api('issues/comments/' + event.comment.id)
    decision = decisionFromComment({ event, issue, comment, reviewer })
  }

  const state = await loadModeration(workspace)
  let entry
  if (!state.rules.some(rule => rule.id === decision.id)) {
    const validation = await loadAndValidateMarketplace(workspace)
    const raw = validation.entries.find(row => row.id === decision.id)
    assert(validation.ok && raw, 'Unknown or invalid marketplace entry')
    const base = env.MARKETPLACE_BASE_URL || 'https://raw.githubusercontent.com/' + MARKET + '/catalog-dist'
    entry = await resolvedEntry(raw, workspace, base.trim().replace(/\/+$/u, ''))
    const live = await api('contents/moderation-targets.v1.json?ref=catalog-dist')
    assert(live.encoding === 'base64' && JSON.parse(Buffer.from(live.content, 'base64'))[entry.id] === targetOf(entry),
      'Published target differs from main')
  }
  if (decision.action === 'RESOLVE') {
    assert(!manual && entry && targetOf(entry) === decision.target, 'Cannot close a report with an active restriction or changed target')
    const closed = await api('issues/' + decision.issue, 'PATCH', { state: 'closed' })
    assert(closed.state === 'closed' && closed.number === decision.issue, 'Could not verify closure')
    return { id: decision.id, action: 'RESOLVE', issue: decision.issue }
  }
  const next = transition(state, decision, entry)
  // One immutable parent, one fixed path. A concurrent main push fails non-fast-forward.
  const parent = await api('git/commits/' + env.GITHUB_SHA)
  assert(sha(parent.tree?.sha), 'No base tree')
  const tree = await api('git/trees', 'POST', { base_tree: parent.tree.sha, tree: [
    { path: statePath, mode: '100644', type: 'blob', content: JSON.stringify(next, null, 2) + '\n' },
  ] })
  assert(sha(tree.sha), 'Invalid tree')
  const commit = await api('git/commits', 'POST', {
    message: 'market: ' + decision.action + ' ' + decision.id + ' (report #' + decision.issue + ')',
    tree: tree.sha, parents: [env.GITHUB_SHA],
  })
  assert(sha(commit.sha), 'Invalid commit')
  const result = await api('git/refs/heads/main', 'PATCH', { sha: commit.sha, force: false })
  assert(result.object?.sha === commit.sha, 'Could not confirm ledger update')
  // A push made with GITHUB_TOKEN does not start the normal push workflow.
  await api('actions/workflows/publish-catalog.yml/dispatches', 'POST', { ref: 'main' })
  return { serial: next.serial, id: decision.id, action: decision.action, commit: commit.sha, publication: 'requested' }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const event = JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const api = async (route, method = 'GET', data) => {
    const result = await fetch(apiUrl + route, { method, redirect: 'error', headers: {
      Authorization: 'Bearer ' + process.env.GH_TOKEN, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json',
    }, body: data && JSON.stringify(data) })
    if (!result.ok) throw new Error('Moderation API request failed (' + result.status + '): ' + route)
    return result.status === 204 ? null : result.json()
  }
  console.log(await moderate(process.env, event, api))
}
