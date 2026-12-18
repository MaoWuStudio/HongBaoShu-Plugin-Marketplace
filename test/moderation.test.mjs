// SPDX-License-Identifier: MPL-2.0
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMarketplaceCatalog } from '../scripts/build-catalog.mjs'
import { decisionFromComment, emptyState, parseCommand, restrictCatalog, statePath, targetOf, transition } from '../scripts/lib/moderation.mjs'
import { moderate } from '../scripts/moderate.mjs'
import { MARKET, reconcile } from '../scripts/lib/submissions.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha = 'a'.repeat(40)
const sample = {
  id: 'notes', source: { kind: 'github', repository: 'example/notes', ref: sha }, packageIds: ['notes'],
}
function fixture(entry = sample) {
  const user = { id: 11, type: 'User', login: 'reviewer' }
  const issue = { number: 128, url: 'https://api.github.com/repos/' + MARKET + '/issues/128',
    state: 'open', labels: [{ name: 'report' }], body: '### Plugin ID\r\n\r\n' + entry.id + '\r\n\r\n### Details\n\npublic' }
  const comment = { user, id: 678, issue_url: issue.url, body: 'HBS-REVOKE ' + entry.id + ' ' + targetOf(entry),
    created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' }
  const event = { action: 'created', sender: user, comment: structuredClone(comment), issue: structuredClone(issue),
    repository: { id: 1479064779, owner: { id: 369803196 }, full_name: MARKET, default_branch: 'main', private: false } }
  return { event, issue, comment, reviewer: 11 }
}
const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_REPOSITORY: MARKET,
  GITHUB_WORKFLOW_REF: MARKET + '/.github/workflows/moderation.yml@refs/heads/main',
  GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'issue_comment', HBS_MODERATION: 'true',
  HBS_REVIEWER_ID: '11', GITHUB_SHA: sha }

for (const [label, change] of [
  ['copied command', f => { f.comment.user.id = 12 }],
  ['edited decision', f => { f.comment.updated_at = 'later' }],
  ['replaced live body', f => { f.comment.body = 'HBS-RESTORE' }],
  ['different issue', f => { f.comment.issue_url += '2' }],
  ['pull request', f => { f.issue.pull_request = {} }],
  ['closed issue', f => { f.issue.state = 'closed' }],
  ['removed label', f => { f.issue.labels = [] }],
  ['wrong ID', f => { f.issue.body = '### Plugin ID\n\nother' }],
  ['ambiguous ID', f => { f.issue.body += '\n### Plugin ID\n\nnotes' }],
  ['manual command', f => { f.comment.body = f.event.comment.body = 'HBS-BLOCK notes ' + targetOf(sample) }],
  ['second line', f => { f.comment.body = f.event.comment.body += '\nHBS-RESTORE notes ' + targetOf(sample) }],
]) {
  test('ignored moderation input: ' + label, () => {
    const f = fixture()
    change(f)
    assert.throws(() => decisionFromComment(f))
  })
}

test('restrict updating, suspend, revoke, explicitly unblock and restore, rejecting replays and downgrades', () => {
  const revoke = decisionFromComment(fixture())
  const hold = transition(emptyState(), { ...revoke, receipt: 'issue-1', action: 'HOLD' }, sample)
  assert.deepEqual(restrictCatalog([sample], hold), [sample])
  const suspend = transition(hold, { ...revoke, receipt: 'issue-2', action: 'SUSPEND' })
  assert.deepEqual(restrictCatalog([sample], suspend), [])
  assert.equal(suspend.rules[0].revoked, false)
  const red = transition(suspend, revoke)
  assert.ok(red.rules[0].revoked)
  assert.throws(() => transition(red, { ...revoke, action: 'SUSPEND', receipt: 'issue-3' }))
  assert.throws(() => transition(emptyState(), revoke, { ...sample, source: { ...sample.source, ref: 'e'.repeat(40) } }))
  const block = transition(red, { ...revoke, action: 'BLOCK', receipt: 'manual-4' })
  assert.deepEqual(restrictCatalog([{ ...sample, id: 'renamed' }], block), [])
  assert.throws(() => transition(block, { ...revoke, action: 'RESTORE', receipt: 'manual-5' }))
  const unblocked = transition(block, { ...revoke, action: 'UNBLOCK', receipt: 'manual-6' })
  assert.ok(unblocked.rules[0].revoked)
  const restored = transition(unblocked, { ...revoke, action: 'RESTORE', receipt: 'manual-7' })
  assert.deepEqual(restrictCatalog([sample], restored), [sample])
  assert.throws(() => transition(restored, revoke, sample))
  assert.throws(() => parseCommand('HBS-REVOKE notes ' + targetOf(sample), true))
})

test('private, replay, unconfigured or shared-account dispatch never writes', async () => {
  const { event } = fixture()
  const api = async () => assert.fail('Unexpected request')
  for (const override of [{ HBS_MODERATION: 'false' }, { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REPOSITORY: 'fork/market' }, { GITHUB_REF: 'refs/heads/other' }]) {
    await assert.rejects(moderate({ ...env, ...override }, event, api), /disabled|operator/u)
  }
  event.repository.private = true
  await assert.rejects(moderate(env, event, api), /disabled/u)
})

test('offline: report → ledger → strict publication → prevent auto-resubmission → independent admin restore', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-moderation-'))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  for (const file of ['shelves.json', 'browser-extensions.v1.json', 'icons']) {
    await fs.cp(path.join(root, file), path.join(tmp, file), { recursive: true })
  }
  await fs.mkdir(path.join(tmp, 'entries'))
  await fs.mkdir(path.join(tmp, 'moderation'))
  const candidates = ['deepwiki', 'github']
  for (const name of candidates) await fs.copyFile(path.join(root, 'entries', name + '.json'), path.join(tmp, 'entries', name + '.json'))
  const build = () => buildMarketplaceCatalog({ root: tmp, release: true })
  const initial = await build()
  const entry = initial.catalog.entries.find(row => row.id === 'deepwiki')
  const { event, issue, comment } = fixture(entry)
  const writes = []
  const api = async (route, method, data) => {
    if (method) writes.push([route, data])
    if (route === 'issues/128') return issue
    if (route === 'issues/comments/678') return comment
    if (route.startsWith('contents/')) return { encoding: 'base64', content: (await fs.readFile(path.join(tmp, 'dist/moderation-targets.v1.json'))).toString('base64') }
    if (route === 'git/commits/' + sha) return { tree: { sha } }
    if (route === 'git/trees') {
      assert.equal(data.tree.length, 1)
      assert.equal(data.tree[0].path, statePath)
      await fs.writeFile(path.join(tmp, statePath), data.tree[0].content)
      return { sha }
    }
    if (route === 'git/commits') return { sha }
    if (route === 'git/refs/heads/main') {
      assert.equal(data.force, false)
      return { object: { sha } }
    }
    if (route === 'collaborators/operator/permission') return { permission: 'admin', user: { id: 22 } }
    assert.equal(route, 'actions/workflows/publish-catalog.yml/dispatches')
  }
  const clear = fixture(entry)
  clear.comment.body = clear.event.comment.body = 'HBS-RESOLVE deepwiki ' + targetOf(entry)
  const clearApi = async (route, method, data) => {
    if (route === 'issues/comments/678') return clear.comment
    if (method) {
      assert.deepEqual([route, method, data], ['issues/128', 'PATCH', { state: 'closed' }])
      return { number: 128, state: 'closed' }
    }
    return api(route)
  }
  assert.equal((await moderate(env, clear.event, clearApi, tmp)).action, 'RESOLVE')
  assert.equal((await moderate(env, event, api, tmp)).publication, 'requested')
  await assert.rejects(moderate(env, clear.event, clearApi, tmp), /active restriction/u)
  assert.equal(writes.length, 4)
  const result = await build()
  assert.deepEqual(result.catalog.entries.map(item => item.id), ['github'])
  const state = JSON.parse(await fs.readFile(path.join(tmp, 'dist/revocations.v1.json')))
  assert.equal(state.rules[0].revoked, true)
  assert.equal(state.rules[0].source.url, entry.source.url)
  const result2 = await reconcile({ review: { schemaVersion: 1, candidates: [{ entryId: entry.id }], held: [], errors: [] },
    api: { main: () => sha, open: () => [] }, settings: { base: sha, submit: true, botId: 44 }, root: tmp })
  assert.equal(result2[0].status, 'moderated')
  await assert.rejects(moderate(env, event, api, tmp), /replayed/u)
  await moderate({ ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'operator',
    GITHUB_ACTOR_ID: '22', GITHUB_RUN_ID: '12' }, { ...event, sender: { login: 'operator', type: 'User', id: 22 },
    inputs: { issue: '128', command: 'HBS-RESTORE deepwiki ' + targetOf(entry) } }, api, tmp)
  assert.equal((await build()).catalog.entries.length, 2)
})
