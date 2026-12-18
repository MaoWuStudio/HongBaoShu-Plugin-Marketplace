// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyCandidates } from '../scripts/verify-candidates.mjs'
import { candidateFor } from '../scripts/stage-reviewed-candidates.mjs'
import { compareCatalogs, checkPublication, summarizeHealth } from '../scripts/lib/health.mjs'
import { collectMetrics, previousEntries } from '../scripts/operations.mjs'

const previous = ['first', 'second', 'third', 'fourth', 'fifth'].map(id => ({ id, source: { kind: 'github', repository: 'owner/' + id } }))
const empty = { rules: [] }

test('candidate staging rejects incomplete data and never mutates sources or changes package names', () => {
  const row = { ...previous[0], id: 'doc' }
  const evidence = { github: [{ id: row.id, repository: 'OWNER/first', commit: 'a'.repeat(40),
    qualityDigest: 'b'.repeat(64), githubIdentity: 'c'.repeat(64) }],
    stdio: [{ id: 'cli', name: 'test-cli', version: '1.2.3', integrity: 'sha512-ZXhhbXBsZQ==' }] }
  assert.equal(candidateFor(row, evidence).source.ref, 'a'.repeat(40))
  assert.equal(row.source.ref, undefined)
  assert.throws(() => candidateFor(previous[1], evidence), /evidence/)
  const tool = { id: 'cli', source: { kind: 'mcp-stdio', command: 'npx', args: ['-y', 'test-cli@latest'] } }
  assert.equal(candidateFor(tool, evidence).source.args[1], 'test-cli@1.2.3')
  assert.equal(tool.source.args[1], 'test-cli@latest')
  evidence.stdio[0].name = 'unknown'
  assert.throws(() => candidateFor(tool, evidence), /evidence/)
})
test('release evidence is bound to exact registry metadata and never confers approval', async () => {
  const tool = { id: 'cli', source: { kind: 'mcp-stdio', command: 'npx', args: ['-y', '@test/cli@latest'] } }
  const row = { id: 'cli', name: '@test/cli', version: '0.0.1', integrity: 'sha512-ZXhhbXBsZQ==' }
  const plan = { github: [], stdio: [row] }
  const observe = async integrity => verifyCandidates([tool], plan, () => assert.fail(), async (url, options) => {
    assert.equal(url, 'https://registry.npmjs.org/%40test%2Fcli/0.0.1')
    assert.equal(options.redirect, 'error')
    return { ok: true, json: async () => ({ name: row.name, version: row.version, dist: { integrity } }) }
  })
  assert.deepEqual((await observe(row.integrity)).stdio, [row])
  assert.equal((await observe(row.integrity)).approved, false)
  assert.equal((await observe('different')).held[0].id, tool.id)
})

test('publication compares IDs, excludes approved removals and retains the previous snapshot on large unexplained drops', () => {
  assert.equal(checkPublication(previous, previous.slice(1), empty).fraction, .2)
  const next = [...previous.slice(2), { id: 'replacement' }, { id: 'replacement2' }]
  assert.throws(() => checkPublication(previous, next, empty), /removals/)
  assert.doesNotThrow(() => checkPublication(previous, next, empty, 20, true))
  assert.throws(() => checkPublication(previous, [], empty, 100), /removals/)
  assert.throws(() => checkPublication(previous, next, empty, NaN), /invalid/i)
  const restricted = { rules: previous.map(item => ({ ...item, action: 'REVOKE' })) }
  assert.equal(checkPublication(previous, [], restricted).fraction, 0)
  assert.deepEqual(compareCatalogs(previous, next, { rules: [{ id: 'first', action: 'HOLD' }] }).missing, ['first', 'second'])
})

test('an empty branch list bootstraps once, missing or malformed snapshots fail and large catalogs use their immutable blob', async () => {
  const refs = [{ ref: 'refs/heads/catalog-dist', object: { sha: 'a'.repeat(40) } }]
  assert.deepEqual(await previousEntries(async () => []), [])
  await assert.rejects(previousEntries(async () => refs), /Incomplete/)
  const content = Buffer.from(JSON.stringify({ schemaVersion: 1, entries: previous })).toString('base64')
  const observed = await previousEntries(async route => {
    if (route.includes('matching-refs')) return refs
    if (route.endsWith('a'.repeat(40))) return { sha: 'b'.repeat(40), encoding: 'none' }
    assert.ok(route.endsWith('b'.repeat(40)))
    return { content, encoding: 'base64' }
  })
  assert.deepEqual(observed, previous)
})

test('metrics come only from public matching repository identities', async () => {
  const metrics = await collectMetrics(previous, async () => ({ data: {
    r0: { nameWithOwner: 'Owner/First', isPrivate: false, isArchived: false, stargazerCount: 1, forkCount: 0, pushedAt: '2026-01-01' },
    r1: { nameWithOwner: 'owner/second', isPrivate: true, isArchived: false },
    r2: { nameWithOwner: 'other/third', isPrivate: false, isArchived: false },
  } }))
  assert.deepEqual(metrics.repositories.map(row => row.repository), ['owner/first'])
})

test('health reports queue age, repeated failures, gaps and duplicate bursts without echoing user text', () => {
  const now = Date.parse('2026-11-03T12:00:00Z')
  const pending = { number: 2, title: 'not-for-output', base: { ref: 'main' }, created_at: '2026-11-01T12:00:00Z' }
  const health = summarizeHealth({ now,
    review: { candidates: [], held: [{ reason: 'quality:duplicate-content' }, { reason: 'publisher-identity-changed' }], errors: [{}] },
    pulls: [pending, { ...pending, number: 1 }, { ...pending, draft: true }],
    runs: { discover: [{ conclusion: 'failure' }, { conclusion: 'cancelled' }], moderation: null, publish: [{ conclusion: 'success' }] },
  })
  assert.deepEqual(health.pending, [{ number: 2, hours: 48 }])
  assert.equal(JSON.stringify(health).includes('not-for-output'), false)
  for (const alert of ['scan-errors', 'source-changed', 'review-backlog', 'repeated-failures:discover', 'history-unavailable:moderation', 'similar-submissions']) {
    assert.ok(health.alerts.includes(alert))
  }
})
