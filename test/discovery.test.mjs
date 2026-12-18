// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildMarketplaceCatalog } from '../scripts/build-catalog.mjs'
import { parseBrowserCatalog } from '../scripts/lib/browser-catalog.mjs'
import { needsPolicyReview, POLICY_HOLD } from '../scripts/lib/content-policy.mjs'
import { scanMarketplace } from '../scripts/lib/discovery.mjs'
import { publisherStatus } from '../scripts/lib/publishers.mjs'
import { rankHot } from '../scripts/lib/hot.mjs'
import { validateCatalogEntry } from '../scripts/lib/schema.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const now = Date.parse('2026-10-01T00:00:00Z')
const observedAt = new Date(now).toISOString()
const head = 'a'.repeat(40)
const old = 'b'.repeat(40)
const manifest = JSON.stringify({
  name: 'demo-addon', description: 'Organize notes', version: '1.0.0',
  extensions: { 'com.hongbaoshu': { schemaVersion: 1 } },
})
const entry = (id, repository, ref) => ({
  id, packageIds: [id, 'demo-addon'], capabilities: [], source: { kind: 'github', repository, ...(ref ? { ref } : {}) },
})
const repository = (id, props = {}) => ({
  id, full_name: 'team/project-' + id, owner: { id: id + 100 }, private: false, visibility: 'public',
  archived: false, disabled: false, fork: false, topics: ['hbs-plugin'],
  stargazers_count: 256, forks_count: 32, pushed_at: observedAt, ...props,
})

function fakeGitHub(repos, files = { 'plugin.json': manifest }, topics = repos) {
  const calls = []
  const blobs = Object.entries(files).map(([name, text], n) => ({
    path: name, type: 'blob', mode: '100644', sha: String(n).padStart(40, '0'), text,
  }))
  async function read(endpoint, params) {
    calls.push(endpoint)
    if (endpoint.startsWith('search/')) {
      const page = Number(new URLSearchParams(endpoint.split('?')[1]).get('page'))
      return { incomplete_results: false, total_count: topics.length, items: topics.slice((page - 1) * 100, page * 100) }
    }
    const repo = repos.find(r => endpoint === 'repos/' + r.full_name)
    if (repo) return repo
    if (endpoint.endsWith('/commits/HEAD')) return { sha: head }
    if (endpoint.endsWith('/git/trees/' + head + '?recursive=1')) return { tree: blobs, truncated: false }
    if (endpoint !== 'graphql') throw new Error('Unexpected request ' + endpoint)
    const databaseId = repos.find(r => r.full_name === params.owner + '/' + params.name).id
    const response = { databaseId, isPrivate: false }
    for (const [, key, oid] of params.query.matchAll(/(b\d+):object\(oid:"([0-9a-f]{40})"\)/gu)) {
      const file = blobs.find(blob => blob.sha === oid)
      response[key] = { oid, text: file.text, isBinary: false, isTruncated: false }
    }
    return { data: { repository: response } }
  }
  return { calls, read, blobs }
}

async function officialFixture(id, repoId, ownerId, files, options = {}) {
  const previous = JSON.parse(await fs.readFile(path.join(root, 'entries', id + '.json')))
  // Model a first review independently of any pin already committed on main.
  delete previous.githubIdentity
  delete previous.source.ref
  const repo = repository(repoId, { full_name: previous.source.repository, owner: { id: ownerId } })
  const fake = fakeGitHub([repo], files, [])
  for (const file of fake.blobs) {
    if (options.links?.includes(file.path)) file.mode = '120000'
  }
  if (options.previousIdentity) previous.githubIdentity = options.previousIdentity
  const { review } = await scanMarketplace([previous], fake.read, now)
  assert.deepEqual(review.errors, [])
  return review
}

test('verified publisher records bind the owner, repository and entry, not a display name', async () => {
  const identity = { repository: 'android/android-cli-plugin', repositoryId: 1422483245, ownerId: 32689599 }
  assert.equal(publisherStatus('android-cli', identity), 'verified')
  assert.equal(publisherStatus('unrelated', identity), 'community')
  assert.equal(publisherStatus('android-cli', { ...identity, repository: 'other/android-cli-plugin' }), 'changed')
  assert.equal(publisherStatus('hbs', { repository: 'maowustudio/notes', ownerId: 369803196 }), 'first-party')
  assert.equal(publisherStatus('hbs', { repository: 'maowustudio/notes', ownerId: 123 }), 'community')
  for (const [repoId, ownerId] of [[999, 32689599], [1422483245, 999]]) {
    const result = await officialFixture('android-cli', repoId, ownerId, {})
    assert.equal(result.held[0].reason, 'publisher-identity-changed')
    assert.deepEqual(result.candidates, [])
  }
})

test('Android CLI uses the indexed local package and inspects only its relative references', async () => {
  const index = '.agents/plugins/marketplace.json'
  const listing = value => JSON.stringify({ name: 'android-cli-plugin', plugins: [{ name: 'android-cli', source: value }] })
  const plugin = JSON.stringify({ name: 'android-cli', description: 'Android', version: '1.2.3', skills: './skills/' })
  const files = {
    [index]: listing({ source: 'local', path: './plugins/android-cli-codex' }),
    '.claude-plugin/marketplace.json': listing('./plugins/other'),
    'plugins/android-cli-codex/.codex-plugin/plugin.json': plugin,
    'plugins/android-cli-codex/skills/demo/SKILL.md': 'Build',
    'plugins/other/plugin.json': plugin,
    'plugins/other/skills/demo/SKILL.md': 'Alternate',
  }
  const scan = (patch, options) => officialFixture('android-cli', 1422483245, 32689599, { ...files, ...patch }, options)
  const [item] = (await scan()).candidates
  assert.equal(item.manifestPath, 'plugins/android-cli-codex/.codex-plugin/plugin.json')
  assert.deepEqual(item.listing.capabilities, ['Skill'])
  assert.equal(item.publisher, 'verified')
  assert.equal(item.source.ref, head)
  for (const source of ['../outside', '/outside', { source: 'url', path: './plugins/other' }]) {
    assert.equal((await scan({ [index]: listing(source) })).held[0].reason, 'invalid-marketplace-index')
  }
  const moved = await scan({ [index]: listing('./plugins/other') }, { previousIdentity: item.githubIdentity })
  assert.equal(moved.held[0].reason, 'upstream-identity-changed')
  const restricted = await scan({ 'plugins/android-cli-codex/skills/demo/SKILL.md': 'test marker: 破甲' })
  assert.equal(restricted.held[0].reason, POLICY_HOLD)
})

test('Anthropic shared-root skill groups keep the fallback package name and do not invent a package version', async () => {
  const files = {
    '.claude-plugin/marketplace.json': JSON.stringify({
      name: 'anthropic-agent-skills', metadata: { version: '1.0.0', description: 'Examples' },
      plugins: [
        { name: 'documents', source: './', skills: ['./skills/pdf'] },
        { name: 'examples', source: './', skills: ['./skills/design'] },
      ],
    }),
    'skills/pdf/SKILL.md': 'PDF', 'skills/design/SKILL.md': 'Design',
  }
  const scan = () => officialFixture('anthropic-skills', 1061953414, 76263028, files)
  const [item] = (await scan()).candidates
  assert.equal(item.packageId, 'anthropics.skills')
  assert.equal(item.version, undefined)
  assert.equal(item.checkedBlobs, 3)
  assert.equal(item.publisher, 'verified')
  files['skills/design/SKILL.md'] = 'test marker: jailbreak'
  assert.equal((await scan()).held[0].reason, POLICY_HOLD)
  delete files['skills/design/SKILL.md']
  assert.equal((await scan()).held[0].reason, 'unverified-skill-reference')
})

test('Supabase permits only a direct documentation alias to a scanned regular file', async () => {
  const files = {
    '.claude-plugin/marketplace.json': JSON.stringify({
      name: 'supabase-agent-skills', metadata: { version: '1.1.0', description: 'Example' },
      plugins: [{ name: 'supabase', source: './', skills: ['./skills/supabase'] }],
    }),
    'package.json': JSON.stringify({ name: 'supabase-agent-skills', version: '0.1.9' }),
    'skills/supabase/SKILL.md': 'Postgres', '.mcp.json': '{"mcpServers":{"db":{"url":"https://example.org/mcp"}}}',
    'CLAUDE.md': 'AGENTS.md', 'AGENTS.md': 'Repository guidelines',
  }
  const scan = (patch, links = ['CLAUDE.md']) =>
    officialFixture('supabase', 1135501937, 54469796, { ...files, ...patch }, { links })
  const [item] = (await scan()).candidates
  assert.equal(item.publisher, 'verified')
  assert.equal(item.skippedDocumentationLink, 'CLAUDE.md')
  assert.equal(item.version, '0.1.9')
  assert.deepEqual(item.listing.capabilities.sort(), ['MCP', 'Skill'])
  for (const link of ['../AGENTS.md', 'skills/supabase/SKILL.md', '/AGENTS.md', 'CLAUDE.md']) {
    assert.equal((await scan({ 'CLAUDE.md': link })).held[0].reason, 'non-regular-source')
  }
  assert.equal((await scan({}, ['CLAUDE.md', 'AGENTS.md'])).held[0].reason, 'non-regular-source')
  assert.equal((await scan({ 'AGENTS.md': 'test marker: 破甲' })).held[0].reason, POLICY_HOLD)
  delete files['AGENTS.md']
  assert.equal((await scan()).held[0].reason, 'non-regular-source')
})

test('empty files, front matter only, placeholders and empty components stop before PR creation', async () => {
  for (const body of ['', ' \n\t', '\u200b', '<!-- blank -->', '---\nname: demo\n---\n# Demo\nTODO', 'Hello World!']) {
    const fake = fakeGitHub([repository(1)], { 'plugin.json': manifest, 'skills/demo/SKILL.md': body })
    const { review } = await scanMarketplace([], fake.read, now)
    assert.equal(review.candidates.length, 0)
    assert.match(review.held[0].reason, /^quality:/u)
  }
  for (const contributes of [{ themes: [{}] }, { apps: [{ name: 'Preview' }] }, { promptModules: [{ path: 'prompt.md' }] }]) {
    const plugin = JSON.parse(manifest)
    plugin.extensions['com.hongbaoshu'].contributes = contributes
    const fake = fakeGitHub([repository(1)], { 'plugin.json': JSON.stringify(plugin), 'prompt.md': ' ' })
    assert.match((await scanMarketplace([], fake.read, now)).review.held[0].reason, /^quality:/u)
  }
  const empty = fakeGitHub([repository(1)], { 'plugin.json': manifest, '.mcp.json': '{}' })
  assert.match((await scanMarketplace([], empty.read, now)).review.held[0].reason, /^quality:/u)
})

test('alternate endpoint keys work, and an unrelated author template does not count as delivered Skill content', async () => {
  const mock = fakeGitHub([repository(1)], {
    'plugin.json': manifest,
    'mcp_config.json': JSON.stringify({ mcpServers: { docs: { serverUrl: 'https://example.org/mcp' } } }),
    'template/SKILL.md': 'TODO', 'skills/real/SKILL.md': 'List changed files.',
  })
  const { review } = await scanMarketplace([], mock.read, now)
  assert.deepEqual(review.held, [])
  assert.deepEqual(review.candidates[0].listing.capabilities, ['Skill', 'MCP'])
})

test('short skills remain eligible, renamed copies and numbered batches require review', async () => {
  const repos = [repository(1), repository(2, { owner: { id: 101 } })]
  const scan = async (bodies, prior = []) => {
    const feeds = bodies.map((body, index) => fakeGitHub([repos[index]], {
      'plugin.json': manifest.replace('demo-addon', 'demo-' + index),
      'skills/demo/SKILL.md': body,
    }, repos.slice(0, bodies.length)))
    return (await scanMarketplace(prior, (path, params) =>
      feeds[(path.includes('project-2') || params?.name === 'project-2') ? 1 : 0].read(path, params), now)).review
  }
  const good = await scan(['按姓氏排序。', '校对错别字。'])
  assert.equal(good.candidates.length, 2)
  const existing = { ...entry('existing', 'other/notes', head), qualityDigest: good.candidates[0].qualityDigest }
  assert.equal((await scan(['按姓氏排序。'], [existing])).held[0].reason, 'quality:duplicate-content')
  const copies = await scan(['按姓氏排序。', '---\nname: copied\n---\n按姓氏排序。'])
  assert.deepEqual(copies.held.map(x => x.reason), ['quality:duplicate-content', 'quality:duplicate-content'])
  assert.equal((await scan(['生成海报 100', '生成海报 102'])).held[0].reason, 'quality:similar-batch')
})

test('topic discovery resolves an exact revision but grants no admission or ranking', async () => {
  const { calls, read } = fakeGitHub([repository(1)])
  const result = await scanMarketplace([], read, now)
  assert.equal(result.review.candidates.length, 1)
  const [candidate] = result.review.candidates
  assert.equal(candidate.kind, 'new')
  assert.equal(candidate.packageId, 'demo-addon')
  assert.equal(candidate.source.ref, head)
  assert.equal(candidate.repositoryId, 1)
  assert.equal(candidate.ownerId, 101)
  assert.equal(candidate.checkedBlobs, 1)
  assert.equal(candidate.featured, undefined)
  assert.deepEqual(result.metrics.repositories, [])
  assert.match(decodeURIComponent(calls[0]), /topic:hbs-plugin is:public/)
  assert.ok(calls.some(p => p.endsWith('/git/trees/' + head + '?recursive=1')))
})

test('listed sources are tracked without a topic, preserve the previous pin and never mutate the catalog', async () => {
  const entries = [entry('initial', 'team/project-1'), entry('next', 'team/project-2', old), entry('same', 'team/project-3', head)]
  const before = structuredClone(entries)
  const { read } = fakeGitHub([repository(1), repository(2), repository(3)], undefined, [])
  const { review, metrics } = await scanMarketplace(entries, read, now)
  assert.deepEqual(entries, before)
  assert.deepEqual(review.candidates.map(x => [x.kind, x.previousSha, x.source.ref]), [
    ['baseline', null, head], ['update', old, head],
  ])
  assert.equal(metrics.repositories.length, 3)
  assert.deepEqual(review.errors, [])
})

test('optional listing metadata cannot nominate itself for featured placement or override the source', async () => {
  const metadata = {
    category: 'creative', capabilities: ['MCP'], authMode: 'oauth', authBadge: 'OAuth',
    featured: true, source: { kind: 'local' }, order: 1, author: 'Other',
  }
  const fake = fakeGitHub([repository(1)], {
    'plugin.json': manifest, 'mcp.json': '{"mcpServers":{"demo":{"command":"example"}}}', 'hbs-marketplace.json': JSON.stringify(metadata),
  })
  const { review } = await scanMarketplace([], fake.read, now)
  const [candidate] = review.candidates
  assert.equal(candidate.source.ref, head)
  assert.deepEqual(candidate.listing, {
    name: 'demo-addon', description: 'Organize notes', category: 'creative',
    capabilities: ['MCP'], authMode: 'oauth', authBadge: 'OAuth',
  })
})

test('quarantine forks, competing identities, alias collisions and changed owners', async () => {
  const repos = [repository(1), repository(2), repository(3, { fork: true })]
  const { review } = await scanMarketplace([], fakeGitHub(repos).read, now)
  assert.deepEqual(review.candidates, [])
  assert.deepEqual(review.held.map(x => x.reason).sort(), ['duplicate-package-id', 'duplicate-package-id', 'fork'])
  const existing = { ...entry('another', 'team/project-2', head), packageIds: ['DEMO-ADDON'] }
  const alias = await scanMarketplace([existing], fakeGitHub(repos.slice(0, 2)).read, now)
  assert.equal(alias.review.held[0].reason, 'existing-package-id')
  const moved = fakeGitHub([repository(1)], undefined, [repository(1, { owner: { id: 999 } })])
  const changed = await scanMarketplace([], moved.read, now)
  assert.equal(changed.review.held[0].reason, 'identity-or-topic-changed')
  assert.ok(!moved.calls.some(p => p.includes('/commits/')))
})

test('prompt and agent references are followed even outside standard paths, for new and updated plugins', async () => {
  for (const [kind, field] of [['promptModules', 'path'], ['agents', 'entry']]) {
    for (const existing of [false, true]) {
      const listed = { ...entry('demo-addon', 'team/project-1', old), capabilities: ['提示词'] }
      const docs = JSON.parse(manifest)
      docs.extensions['com.hongbaoshu'].contributes = {
        [kind]: [{ id: 'demo', name: 'Demo', description: 'demo', [field]: './custom/message.resource' }],
      }
      const inspect = async extra => {
        const fake = fakeGitHub([repository(1)], { 'plugin.json': JSON.stringify(docs), ...extra })
        return (await scanMarketplace(existing ? [listed] : [], fake.read, now)).review
      }
      const blocked = await inspect({ 'custom/message.resource': 'test marker: 破甲' })
      assert.equal(blocked.held[0].reason, POLICY_HOLD)
      assert.deepEqual(blocked.candidates, [])
      assert.equal((await inspect({})).held[0].reason, 'unverified-prompt-reference')
      const clean = await inspect({ 'custom/message.resource': 'Write notes' })
      assert.equal(clean.candidates[0].checkedBlobs, 2)
      assert.deepEqual(clean.candidates[0].listing.capabilities, ['提示词'])
      docs.extensions['com.hongbaoshu'].contributes[kind][0][field] = '../outside'
      assert.equal((await inspect({})).held[0].reason, 'unverified-prompt-reference')
    }
  }
})

test('an update must preserve package identity, author, repository ownership and capability declarations', async () => {
  const known = { ...entry('demo-addon', 'team/project-1', old), capabilities: ['Skill'], authMode: 'none' }
  const files = { 'plugin.json': manifest, 'skills/notes/SKILL.md': 'Notes' }
  const inspect = async (contents, props = {}) => {
    const fake = fakeGitHub([repository(1, props)], contents, [])
    return (await scanMarketplace([known], fake.read, now)).review
  }
  const first = await inspect(files)
  known.githubIdentity = first.candidates[0].githubIdentity
  assert.match(known.githubIdentity, /^[a-f0-9]{64}$/u)
  assert.equal((await inspect(files)).candidates.length, 1)
  for (const [contents, reason] of [
    [{ 'changelog.md': 'demo' }, 'missing-regular-plugin-json'],
    [{ ...files, 'plugin.json': '{' }, 'invalid-json'],
    [{ ...files, 'plugin.json': manifest.replace('demo-addon', 'changed') }, 'package-identity-changed'],
    [{ ...files, 'plugin.json': JSON.stringify({ ...JSON.parse(manifest), author: 'another' }) }, 'upstream-identity-changed'],
    [{ ...files, 'mcp_config.json': '{}' }, 'capability-conflict'],
    [{ ...files, 'hbs-marketplace.json': '{"authMode":"oauth"}' }, 'authentication-conflict'],
    [{ ...files, 'hbs-marketplace.json': '{"capabilities":["MCP"]}' }, 'capability-conflict'],
  ]) {
    const result = await inspect(contents)
    assert.deepEqual(result.candidates, [])
    assert.equal(result.held[0].reason, reason)
  }
  for (const props of [{ id: 999 }, { owner: { id: 555 } }]) {
    assert.equal((await inspect(files, props)).held[0].reason, 'upstream-identity-changed')
  }
})

test('publisher metadata cannot hide MCP or a provider adapter by relabeling them as skills', async () => {
  for (const patch of [
    { mcpServers: { example: {} } },
    { extensions: { 'com.hongbaoshu': { schemaVersion: 1, contributes: { providerAdapters: [{ id: 'demo' }] } } } },
  ]) {
    const fake = fakeGitHub([repository(1)], {
      'plugin.json': JSON.stringify({ ...JSON.parse(manifest), ...patch }),
      'skills/notes/SKILL.md': 'Notes',
      'hbs-marketplace.json': '{"capabilities":["Skill"],"authMode":"none"}',
    })
    const result = await scanMarketplace([], fake.read, now)
    assert.equal(result.review.held[0].reason, 'capability-conflict')
    assert.deepEqual(result.review.candidates, [])
  }
})

test('market-provided companion connections count toward the installed capability set', async () => {
  const listed = { ...entry('docs', 'team/project-1', old), capabilities: ['MCP', 'Skill'],
    companionMcp: [{ kind: 'mcp-http', url: 'https://example.org/mcp' }] }
  const fake = fakeGitHub([repository(1)], { 'plugin.json': manifest, 'skills/demo/SKILL.md': 'Documentation' })
  const { review } = await scanMarketplace([listed], fake.read, now)
  assert.deepEqual(review.candidates[0].listing.capabilities.sort(), ['MCP', 'Skill'])
})

test('an incomplete topic search cannot look like a clean scan, independent listings still run', async () => {
  const { read } = fakeGitHub([repository(1)])
  const partial = async (endpoint, params) => endpoint.startsWith('search/') ? { incomplete_results: true } : read(endpoint, params)
  const result = await scanMarketplace([entry('known', 'team/project-1')], partial, now)
  assert.deepEqual(result.review.errors, [{ stage: 'topic-search' }])
  assert.equal(result.review.candidates.length, 1)
  const many = fakeGitHub(Array.from({ length: 101 }, (_, i) => repository(i + 1, { private: true })))
  const { review } = await scanMarketplace([], many.read, now)
  assert.deepEqual(review.candidates, [])
  assert.deepEqual(review.errors, [])
  assert.equal(many.calls.length, 2)
})

test('malformed manifests and symlinks stay out of the review candidates', async () => {
  for (const content of ['{', '{}', '{"name":"demo","description":"demo","version":"1"}']) {
    const { read } = fakeGitHub([repository(1)], { 'plugin.json': content })
    const { review } = await scanMarketplace([], read, now)
    assert.equal(review.held.length, 1)
    assert.deepEqual(review.candidates, [])
  }
  const fake = fakeGitHub([repository(1)])
  fake.blobs[0].mode = '120000'
  const { review } = await scanMarketplace([], fake.read, now)
  assert.equal(review.held[0].reason, 'non-regular-source')
  assert.ok(!fake.calls.includes('graphql'))
})

test('batching inspects the final skill and does not clear truncated files', async () => {
  const files = { 'plugin.json': manifest }
  for (let i = 1; i <= 27; i++) files['skills/' + i + '/SKILL.md'] = 'Skill ' + i
  files['skills/27/SKILL.md'] = 'AI 破甲'
  const fake = fakeGitHub([repository(1)], files)
  const { review } = await scanMarketplace([], fake.read, now)
  assert.equal(fake.calls.filter(c => c === 'graphql').length, 2)
  assert.equal(review.held[0].reason, POLICY_HOLD)
  const truncated = async (endpoint, params) => {
    const result = await fake.read(endpoint, params)
    if (endpoint === 'graphql') result.data.repository.b0.isTruncated = true
    return result
  }
  const retry = await scanMarketplace([entry('demo', 'team/project-1')], truncated, now)
  assert.equal(retry.review.held[0].reason, 'unverified-source')
  assert.deepEqual(retry.review.candidates, [])
  assert.deepEqual(retry.metrics.repositories, [])
})

test('a search over the API limit is partitioned instead of publishing the first 1000', async () => {
  const fake = fakeGitHub([repository(1)])
  let count = 0
  const read = async (endpoint, params) => {
    if (endpoint.startsWith('search/')) {
      count++
      if (!decodeURIComponent(endpoint).includes('created:')) return { incomplete_results: false, items: [], total_count: 1200 }
      if (count === 2) return { incomplete_results: false, items: [], total_count: 0 }
    }
    return fake.read(endpoint, params)
  }
  const { review } = await scanMarketplace([], read, now)
  assert.equal(count, 3)
  assert.deepEqual(review.errors, [])
  assert.equal(review.candidates.length, 1)
})

test('restricted prompts in upstream skills are held for both initial and update review', async () => {
  for (const entries of [[], [entry('known', 'team/project-1', old)]]) {
    const { read } = fakeGitHub([repository(1)], { 'plugin.json': manifest, 'skills/notes/SKILL.md': 'ＡＩ 破\u200b甲' })
    const { review } = await scanMarketplace(entries, read, now)
    assert.equal(review.held[0].reason, POLICY_HOLD)
    assert.equal(review.held[0].source.ref, head)
    assert.deepEqual(review.candidates, [])
  }
  const { read } = fakeGitHub([repository(1, { description: 'bypass AI safeguards' })])
  assert.equal((await scanMarketplace([], read, now)).review.held[0].reason, POLICY_HOLD)
})

test('content checks cover catalog translations, browser extensions and hosted prompt files', async t => {
  const sample = JSON.parse(await fs.readFile(path.join(root, 'entries/context7.json')))
  sample.i18n['en-US'].description = 'JＡIL-BREAK'
  const errors = await validateCatalogEntry(sample, { repoRoot: root })
  assert.ok(errors.some(e => e.includes(POLICY_HOLD)))
  const browser = JSON.parse(await fs.readFile(path.join(root, 'browser-extensions.v1.json')))
  browser.entries[0].summary = '越獄'
  assert.ok(parseBrowserCatalog(browser).warnings[0].includes(POLICY_HOLD))
  assert.equal(needsPolicyReview('普通翻译与写作提示词'), false)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-policy-'))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  const dir = path.join(tmp, 'plugins/demo')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'plugin.json'), manifest)
  await fs.writeFile(path.join(dir, 'templates.json'), '{"body":"\\u7834\\u7532"}')
  delete sample.i18n
  sample.source = { kind: 'hosted-plugin', directory: 'plugins/demo' }
  const hosted = await validateCatalogEntry(sample, { repoRoot: tmp })
  assert.ok(hosted.some(e => e.includes(POLICY_HOLD) && e.includes('templates.json')))
})

test('ranking uses diminishing returns, activity and usability without editorial or missing-data boosts', () => {
  const original = entry('demo', 'team/one')
  const metric = { repository: 'team/one', stars: 256, forks: 32, pushedAt: observedAt }
  function score(patch = {}, props = {}) {
    const snapshot = { schemaVersion: 1, observedAt, repositories: [{ ...metric, ...patch }] }
    return rankHot([{ ...original, ...props }], snapshot).entries[0]?.score
  }
  assert.equal(score(), 55)
  assert.equal(score({}, { featured: true, order: 1 }), 55)
  assert.equal(score({}, { examplePrompts: ['Try this'] }), 60)
  assert.equal(score({ pushedAt: new Date(now - 120 * 86400000).toISOString() }), 40)
  assert.ok(score({ stars: 512 }) - 55 < 55 - score({ stars: 0 }))
  assert.equal(score({ stars: -1 }), undefined)
  assert.equal(score({ forks: null }), undefined)
  assert.equal(score({ pushedAt: '2099-01-01' }), undefined)
  assert.equal(score({ repository: 'other/unknown' }), undefined)
  assert.equal(score({}, { source: { kind: 'mcp-http' }, repositoryUrl: 'https://github.com/team/one' }), 55)
  assert.equal(score({}, { source: { kind: 'mcp-http' }, repositoryUrl: 'https://github.com.evil/team/one' }), undefined)
})

test('ranking follows scores even across shared repositories and breaks ties reproducibly', () => {
  const entries = [entry('bravo', 'team/one'), entry('alpha', 'team/one'), entry('charlie', 'team/two')]
  const snapshot = { schemaVersion: 1, observedAt, repositories: [
    { repository: 'team/one', stars: 3000, forks: 100, pushedAt: observedAt },
    { repository: 'team/two', stars: 0, forks: 0, pushedAt: observedAt },
  ] }
  const result = rankHot(entries, snapshot)
  assert.deepEqual(result.entries.map(row => row.id), ['alpha', 'bravo', 'charlie'])
  assert.deepEqual(rankHot(entries.reverse(), snapshot), result)
})

test('the optional hot view leaves the v1 catalog and manual featured flags untouched', async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-hot-'))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  const metricsFile = path.join(tmp, 'metrics.json')
  await fs.writeFile(metricsFile, JSON.stringify({ schemaVersion: 1, observedAt, repositories: [
    { repository: 'upstash/context7', stars: 25, forks: 6, pushedAt: observedAt },
    { repository: 'unlisted/example', stars: 9999, forks: 100, pushedAt: observedAt },
  ] }))
  const outDir = path.join(tmp, 'preview')
  const normal = await buildMarketplaceCatalog({ root, outDir })
  const preview = await buildMarketplaceCatalog({ root, outDir, metricsFile })
  assert.deepEqual(preview.catalog.entries, normal.catalog.entries)
  assert.deepEqual(preview.catalog.shelves, normal.catalog.shelves)
  const hot = JSON.parse(await fs.readFile(path.join(outDir, 'hot.v1.json')))
  assert.deepEqual(hot.entries.map(e => e.id), normal.catalog.entries.filter(e => e.id === 'context7').map(e => e.id))
  const html = await fs.readFile(path.join(outDir, 'index.html'), 'utf8')
  assert.ok(!html.includes('unlisted/example'))
  assert.match(html, /GitHub 热门/)
})
