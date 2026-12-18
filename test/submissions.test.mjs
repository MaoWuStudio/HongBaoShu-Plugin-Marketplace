// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runLive } from '../scripts/submissions.mjs'
import { scanMarketplace } from '../scripts/lib/discovery.mjs'
import { marketGitHub } from '../scripts/lib/market-github.mjs'
import { MARKET, reconcile } from '../scripts/lib/submissions.mjs'
import { buildMarketplaceCatalog } from '../scripts/build-catalog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const base = '1'.repeat(40)
const upstream = '2'.repeat(40)
const head = '3'.repeat(40)
const older = '4'.repeat(40)
const merged = '5'.repeat(40)
const manifest = '6'.repeat(40)
const identity = { repository: 'example/notes', repositoryId: 7, ownerId: 8 }
const source = { kind: 'github', repository: identity.repository, ref: upstream }
const [candidate] = (await scanMarketplace([], upstreamRead)).review.candidates
const review = items => ({ schemaVersion: 1, candidates: items, errors: [], held: [] })
const repo = { full_name: MARKET }
const approval = { user: { id: 11 }, state: 'APPROVED', commit_id: head, body: 'Reviewed\nHBS-GREEN ' + upstream }

function fixture() {
  const state = {
    main: base, prs: [], writes: [], reviews: [], files: [], ref: null,
    checks: [{ status: 'completed', conclusion: 'success' }], status: { total_count: 0 },
    settings: { submit: true, merge: true, base, reviewerId: 11, botId: 17 },
  }
  const api = marketGitHub({ readToken: 'reader', writeToken: 'writer', request: async (url, init) => {
    const { pathname, searchParams } = new URL(url)
    assert.equal(init.redirect, 'error')
    assert.ok(url.startsWith('https://api.github.com/repos/' + MARKET + '/'))
    const endpoint = pathname.slice(('/repos/' + MARKET + '/').length)
    const ok = data => ({ ok: true, json: async () => structuredClone(data) })
    const body = init.body && JSON.parse(init.body)
    if (init.method === 'GET') {
      assert.equal(init.headers.Authorization, 'Bearer reader')
      if (endpoint === 'git/ref/heads/main') return ok({ object: { sha: state.main } })
      if (endpoint === 'collaborators') {
        assert.equal(searchParams.get('permission'), 'admin')
        return ok(state.admins ?? [{ id: 20, permissions: { admin: true } }])
      }
      if (endpoint === 'pulls') {
        const branch = searchParams.get('head')?.split(':')[1]
        return ok(state.prs.filter(pr => branch ? pr.head.ref === branch : pr.state === 'open'))
      }
      if (endpoint === 'pulls/12') return ok(state.prs[0])
      if (endpoint === 'pulls/12/files') return ok(state.files)
      if (endpoint === 'pulls/12/reviews') return ok(state.reviews)
      if (endpoint === 'git/commits/' + base) return ok({ tree: { sha: 'initial-tree' } })
      if (endpoint === 'git/commits/' + head) return ok({ tree: { sha: 'new-tree' }, parents: [{ sha: base }] })
      if (endpoint.startsWith('git/ref/heads/codex/market/')) return state.ref ? ok(state.ref) : { status: 404 }
      if (endpoint === 'actions/workflows/pr-check.yml/runs') {
        assert.equal(searchParams.get('head_sha'), head)
        return ok({ workflow_runs: state.runs, total_count: state.runs.length })
      }
      if (endpoint === 'commits/' + head + '/check-runs') return ok({ check_runs: state.checks, total_count: state.checks.length })
      if (endpoint === 'commits/' + head + '/status') return ok(state.status)
    } else {
      assert.equal(init.headers.Authorization, 'Bearer writer')
      state.writes.push([endpoint, body])
      if (endpoint === 'git/trees') {
        assert.equal(body.tree.length, 1)
        const [file] = body.tree
        state.row = JSON.parse(file.content)
        const bytes = Buffer.from(file.content)
        const hash = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
        state.files = [{ filename: file.path, status: state.previous ? 'modified' : 'added', sha: hash }]
        return ok({ sha: 'new-tree' })
      }
      if (endpoint === 'git/commits') {
        assert.deepEqual(body.parents, [base])
        return ok({ sha: head })
      }
      if (endpoint === 'git/refs') {
        state.ref = { object: { sha: body.sha } }
        return ok(state.ref)
      }
      if (endpoint === 'pulls') {
        if (state.failOnce) {
          state.failOnce = false
          return { ok: false, status: 503 }
        }
        state.prs.push({
          number: 12, state: 'open', draft: false, merged: false, mergeable: true, mergeable_state: 'clean',
          user: { id: 17, type: 'Bot' }, head: { repo, ref: body.head, sha: head },
          base: { repo, ref: body.base, sha: base }, commits: 1, changed_files: 1,
        })
        state.runs = [{
          id: 15, event: 'pull_request', head_sha: head, head_branch: body.head, head_repository: repo,
          pull_requests: [{ number: 12 }], status: 'completed', conclusion: 'success',
        }]
        return ok(state.prs[0])
      }
      if (endpoint === 'pulls/12/merge') {
        assert.equal(init.method, 'PUT')
        assert.deepEqual(body, { sha: head, merge_method: 'squash' })
        if (state.race) return { ok: false, status: 409 }
        state.main = merged
        return ok({ merged: true, sha: merged })
      }
    }
    throw new Error('Unexpected simulated API call: ' + endpoint)
  } })
  state.run = async (item = candidate, read = upstreamRead) => {
    const results = await reconcile({
      review: { ...review([item]), errors: state.scanErrors ?? [] },
      entries: state.previous ? [state.previous] : [], api, root: path.join(root, 'test'), read, settings: state.settings,
    })
    return results[0]?.status
  }
  return state
}

function upstreamRead(endpoint, params) {
  if (endpoint.startsWith('search/')) return { incomplete_results: false, total_count: 1, items: [{ ...identity, id: 7, full_name: identity.repository, owner: { id: 8 }, private: false }] }
  if (endpoint === 'repos/example/notes') return {
    id: 7, owner: { id: 8 }, full_name: identity.repository, private: false, archived: false,
    disabled: false, visibility: 'public', fork: false, topics: ['hbs-plugin'],
  }
  if (endpoint.endsWith('/commits/HEAD')) return { sha: upstream }
  if (endpoint.endsWith('/git/trees/' + upstream + '?recursive=1')) return {
    truncated: false, tree: [
      { path: 'plugin.json', mode: '100644', type: 'blob', sha: manifest },
      { path: 'skills/notes/SKILL.md', mode: '100644', type: 'blob', sha: '7'.repeat(40) },
    ],
  }
  assert.equal(endpoint, 'graphql')
  assert.match(params.query, /object\(oid:/u)
  const text = JSON.stringify({
    name: 'notes', version: '1.0.0', description: 'Take notes', skills: ['./skills'],
    extensions: { 'com.hongbaoshu': { schemaVersion: 1, displayName: 'Notes' } },
    featured: true, order: 1, homepageUrl: 'https://attacker.invalid',
  })
  return { data: { repository: {
    databaseId: 7, isPrivate: false,
    b0: { oid: manifest, isTruncated: false, isBinary: false, text },
    b1: { oid: '7'.repeat(40), isTruncated: false, isBinary: false, text: 'Take notes' },
  } } }
}

test('offline path: discover → create one pinned PR → green review → merge → build a real catalog', async t => {
  const { review: scan } = await scanMarketplace([], upstreamRead)
  const [item] = scan.candidates
  const state = fixture()
  assert.equal(await state.run(item), 'submitted')
  assert.equal(state.prs.length, 1)
  assert.equal(state.files[0].filename, 'entries/notes.json')
  assert.equal(state.row.featured, undefined)
  assert.equal(state.row.order, undefined)
  assert.equal(state.row.homepageUrl, 'https://github.com/example/notes')
  assert.equal(await state.run(item), 'awaiting-green')
  assert.equal(state.writes.length, 4)
  state.reviews.push(approval)
  assert.equal(await state.run(item), 'merged')
  assert.equal(state.main, merged)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-sim-'))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  for (const name of ['shelves.json', 'browser-extensions.v1.json', 'icons/browser']) {
    await fs.cp(path.join(root, name), path.join(tmp, name), { recursive: true })
  }
  await fs.mkdir(path.join(tmp, 'entries'))
  await fs.writeFile(path.join(tmp, state.files[0].filename), state.writes[0][1].tree[0].content)
  const { catalog } = await buildMarketplaceCatalog({ root: tmp, release: true })
  assert.deepEqual(catalog.entries[0].source, source)
  assert.equal(catalog.entries[0].githubIdentity, undefined)
})

test('baseline and update only pin an existing entry, preserving subdirectory, aliases and manual placement', async () => {
  const state = fixture()
  await state.run()
  for (const ref of [undefined, older]) {
    const job = fixture()
    const from = { ...source, subdirectory: 'plugins/demo' }
    if (ref) from.ref = ref
    else delete from.ref
    job.previous = { ...state.row, source: from, featured: true, order: 2, packageIds: ['notes', 'legacy'] }
    const item = { ...candidate, kind: ref ? 'update' : 'baseline', entryId: 'notes', source, previousSha: ref ?? null }
    assert.equal(await job.run(item), 'submitted')
    assert.deepEqual(job.row, { ...job.previous, source: { ...from, ref: upstream } })
    job.reviews = [approval]
    assert.equal(await job.run(item), 'merged')
  }
})

test('reviewed PR keeps its immutable upstream pin while a later upstream revision waits', async () => {
  const job = fixture()
  assert.equal(await job.run(), 'submitted')
  job.reviews = [approval]
  assert.equal(await job.run({ ...candidate, source: { ...source, ref: older } }, upstreamRead), 'merged')
  assert.equal(job.row.source.ref, upstream)
})

test('PR creation can recover after an API outage without overwriting a branch or reviving a closed PR', async () => {
  const job = fixture()
  job.failOnce = true
  assert.equal(await job.run(), 'error')
  assert.equal(await job.run(), 'submitted')
  assert.equal(job.writes.filter(([endpoint]) => endpoint === 'git/refs').length, 1)
  job.prs[0].state = 'closed'
  assert.equal(await job.run(), 'already-submitted')
  assert.equal(job.prs.length, 1)
})

test('private repository, disabled switches, untrusted workflows and incomplete scans cannot write', async () => {
  const fail = () => assert.fail('No network expected')
  assert.deepEqual(await runLive({}, fail), [])
  await assert.rejects(runLive({ HBS_AUTO_PR: 'true' }, fail), /official main/)
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: MARKET, GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: MARKET + '/.github/workflows/discover.yml@refs/heads/main',
    GITHUB_EVENT_NAME: 'schedule', GH_TOKEN: 'reader', HBS_MARKET_TOKEN: 'writer',
    HBS_BOT_SLUG: 'demo', HBS_AUTO_PR: 'true',
  }
  await assert.rejects(runLive(env, async (_, options) => {
    assert.equal(options.method, 'GET')
    return { ok: true, json: () => ({ ...repo, private: true, visibility: 'private' }) }
  }), /not public/)
  const job = fixture()
  job.settings.merge = false
  assert.equal(await job.run(), 'submitted')
  job.reviews = [approval]
  assert.equal(await job.run(), 'pending')
  assert.equal(job.main, base)
  const partial = { ...review([candidate]), errors: [{ stage: 'topic-search' }] }
  await assert.rejects(reconcile({ settings: job.settings, review: partial }), /Incomplete scan/)
})

test('unsafe metadata or an unknown authentication method cannot open a PR', async () => {
  const job = fixture()
  assert.equal(await job.run({ ...candidate, listing: { ...candidate.listing, description: 'AI 破甲' } }), 'invalid-listing')
  assert.equal(await job.run({ ...candidate, listing: { ...candidate.listing, capabilities: ['MCP'] } }), 'missing-auth-mode')
  assert.equal(await job.run({ ...candidate, packageId: '../bad' }), 'invalid-target')
  assert.deepEqual(job.writes, [])
})

test('a changed owner, a stale main or a disabled submission switch stops writes', async () => {
  const job = fixture()
  const moved = () => ({ ...upstreamRead('repos/example/notes'), owner: { id: 123 } })
  assert.equal(await job.run(candidate, moved), 'identity-or-base-changed')
  job.settings.submit = false
  assert.equal(await job.run(), 'disabled')
  job.settings.submit = true
  job.main = older
  await assert.rejects(job.run(), /Outdated scan/)
  job.main = base
  assert.deepEqual(job.writes, [])
  assert.equal(await job.run(), 'submitted')
  job.reviews.push(approval)
  assert.equal(await job.run(candidate, moved), 'identity-or-base-changed')
  assert.equal(job.main, base)
})

test('a verified publisher reuses identity evidence but still requires independent approval on the pinned PR', async () => {
  const job = fixture()
  job.previous = JSON.parse(await fs.readFile(path.join(root, 'entries/android-cli.json')))
  delete job.previous.source.ref
  delete job.previous.githubIdentity
  const row = {
    ...candidate, kind: 'baseline', entryId: 'android-cli', packageId: 'android-cli',
    repository: 'android/android-cli-plugin', repositoryId: 1422483245, ownerId: 32689599,
    source: { kind: 'github', repository: 'android/android-cli-plugin', ref: upstream },
    previousSha: null,
  }
  const read = () => ({
    id: row.repositoryId, full_name: row.repository, owner: { id: row.ownerId },
    visibility: 'public', private: false, disabled: false, archived: false,
  })
  assert.equal(await job.run({ ...row, ownerId: 123, publisher: 'verified' }, read), 'invalid-target')
  assert.equal(await job.run(row, read), 'submitted')
  assert.match(job.writes.at(-1)[1].body, /identity previously verified.*Code review still required/u)
  assert.equal(await job.run(row, read), 'awaiting-green')
  job.reviews = [{ ...approval, body: 'HBS-GREEN ' + older }]
  assert.equal(await job.run(row, read), 'awaiting-green')
  job.reviews = [approval]
  assert.equal(await job.run(row, read), 'merged')
})

test('one repository read failure does not stop healthy submissions or approve the affected one', async () => {
  const job = fixture()
  job.scanErrors = [{ repository: 'team/gone', stage: 'metadata' }]
  assert.equal(await job.run(), 'submitted')
  job.reviews = [approval]
  job.scanErrors.push({ repository: identity.repository, stage: 'content' })
  assert.equal(await job.run(), 'scan-error')
  assert.equal(job.main, base)
  job.scanErrors.pop()
  assert.equal(await job.run(), 'merged')
})

test('only verified admins and the designated reviewer can block with a change request', async () => {
  const job = fixture()
  assert.equal(await job.run(), 'submitted')
  job.reviews = [approval, { state: 'CHANGES_REQUESTED', user: { id: 55 }, author_association: 'MEMBER' }]
  job.admins = []
  assert.equal(await job.run(), 'error')
  job.admins = [{ id: 55, permissions: { admin: true } }]
  assert.equal(await job.run(), 'awaiting-green')
  job.admins = [{ id: 20, permissions: { admin: true } }]
  assert.equal(await job.run(), 'merged')
})

test('an automated submission ignores previous manual draft PRs', async () => {
  const job = fixture()
  const draft = {
    number: 1, draft: true, state: 'open', head: { repo, ref: 'codex/dot-review-test' },
    base: { repo, ref: 'main' }, user: { id: 123, type: 'User' },
  }
  const before = structuredClone(draft)
  job.prs.push(draft)
  assert.equal(await job.run(), 'submitted')
  assert.deepEqual(job.prs[0], before)
  assert.ok(job.writes.every(([route]) => !route.startsWith('pulls/1/')))
})

const invalid = {
  draft: job => { job.prs[0].draft = true },
  'different bot': job => { job.prs[0].user.id = 999 },
  'wrong reviewer': job => { job.reviews[0].user = { id: 12 } },
  'stale approval': job => { job.reviews[0].commit_id = older },
  'wrong upstream SHA': job => { job.reviews[0].body = 'HBS-GREEN ' + older },
  'unmarked approval': job => { job.reviews[0].body = 'LGTM' },
  'dismissed approval': job => { job.reviews.push({ state: 'DISMISSED', user: { id: 11 } }) },
  'later yellow review': job => { job.reviews.push({ state: 'COMMENTED', user: { id: 11 }, body: 'needs owner review' }) },
  'requested changes': job => { job.reviews.push({ state: 'CHANGES_REQUESTED', user: { id: 20 } }) },
  'extra files': job => { job.prs[0].changed_files++ },
  'changed catalog bytes': job => { job.files[0].sha = older },
  'wrong base': job => { job.prs[0].base.ref = 'elsewhere' },
  'pending workflow': job => { job.runs[0].status = 'in_progress' },
  'failed CI': job => { job.checks[0].conclusion = 'failure' },
  'other workflow head': job => { job.runs[0].head_sha = older },
  'other PR': job => { job.runs[0].pull_requests = [{ number: 99 }] },
  'failed commit status': job => { job.status = { total_count: 1, state: 'failure' } },
  'concurrent new push': job => { job.race = true },
}

for (const [name, change] of Object.entries(invalid)) {
  test('do not merge: ' + name, async () => {
    const job = fixture()
    assert.equal(await job.run(), 'submitted')
    job.reviews.push(structuredClone(approval))
    change(job)
    assert.notEqual(await job.run(), 'merged')
    assert.equal(job.main, base)
    assert.equal(job.writes.length, name === 'concurrent new push' ? 5 : 4)
  })
}
