// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { buildMarketplaceCatalog } from '../scripts/build-catalog.mjs'
import { loadAndValidateMarketplace, validateCatalogEntry } from '../scripts/lib/schema.mjs'
import { startPreviewServer } from '../scripts/preview-server.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseZipEntries(zipBuffer) {
  const view = new DataView(zipBuffer.buffer, zipBuffer.byteOffset, zipBuffer.byteLength)
  const eocdOffset = zipBuffer.length - 22
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50, 'Valid EOCD signature')
  const count = view.getUint16(eocdOffset + 10, true)
  let cdOffset = view.getUint32(eocdOffset + 16, true)
  const files = new Map()

  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(cdOffset, true), 0x02014b50, 'Valid central directory header')
    const method = view.getUint16(cdOffset + 10, true)
    const compressedSize = view.getUint32(cdOffset + 20, true)
    const nameLen = view.getUint16(cdOffset + 28, true)
    const extraLen = view.getUint16(cdOffset + 30, true)
    const commentLen = view.getUint16(cdOffset + 32, true)
    const externalAttr = view.getUint32(cdOffset + 38, true)
    const localOffset = view.getUint32(cdOffset + 42, true)
    const posixType = (externalAttr >>> 16) & 0xf000
    assert.equal(posixType, 0x8000, 'Entry must be marked as a regular Unix file')

    const name = zipBuffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8')
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, 'Valid local file header')
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)
    const content = method === 8 ? inflateRawSync(compressed) : compressed
    files.set(name, content.toString('utf8'))

    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return files
}

test('all repository marketplace entries validate cleanly with complete en-US i18n', async () => {
  const result = await loadAndValidateMarketplace(repoRoot)
  assert.equal(result.ok, true, result.errors.join('\n'))
  assert.ok(result.entries.length >= 40, `Expected at least 40 entries, got ${result.entries.length}`)
  assert.equal(result.shelves.length, 9)
  for (const entry of result.entries) {
    assert.ok(entry.i18n?.['en-US'], `Expected en-US localization for ${entry.id}`)
  }
})

test('validator rejects unsafe URLs, path traversal, filename mismatch, and disallowed stdio commands', async () => {
  const badEntry = {
    schemaVersion: 1,
    id: 'bad-demo',
    name: 'Bad Demo',
    summary: 'Invalid entry for testing',
    description: 'Invalid entry for testing',
    category: 'coding-dev-tools',
    capabilities: ['MCP'],
    authMode: 'none',
    authBadge: 'Free',
    author: 'Tester',
    homepageUrl: 'http://127.0.0.1:8080/insecure',
    repositoryUrl: 'https://user:pass@github.com/org/repo',
    source: {
      kind: 'mcp-stdio',
      serverKey: 'bad',
      name: 'Bad',
      command: 'bash',
      args: ['-c', 'echo hi'],
    },
    packageIds: ['bad-demo'],
    iconGlyph: 'github',
    iconAccent: '#123456',
  }

  const errors = await validateCatalogEntry(badEntry, { expectedFileId: 'different-name', repoRoot })
  assert.ok(errors.some(e => e.includes('must match filename')))
  assert.ok(errors.some(e => e.includes('must use https://')))
  assert.ok(errors.some(e => e.includes('must not embed credentials')))
  assert.ok(errors.some(e => e.includes('source.command must be one of')))

  const traversalEntry = {
    ...badEntry,
    id: 'traversal-demo',
    homepageUrl: 'https://example.com',
    repositoryUrl: 'https://github.com/example/repo',
    source: {
      kind: 'github',
      repository: 'example/repo',
      subdirectory: '../secrets',
    },
  }
  const traversalErrors = await validateCatalogEntry(traversalEntry, { expectedFileId: 'traversal-demo', repoRoot })
  assert.ok(traversalErrors.some(e => e.includes('path traversal')))
})

test('buildMarketplaceCatalog packages hosted-plugin directories into deterministic verified ZIPs', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-mkt-hosted-'))
  try {
    await fs.copyFile(path.join(repoRoot, 'browser-extensions.v1.json'), path.join(tempRoot, 'browser-extensions.v1.json'))
    await fs.copyFile(path.join(repoRoot, 'shelves.json'), path.join(tempRoot, 'shelves.json'))
    await fs.mkdir(path.join(tempRoot, 'entries'), { recursive: true })
    await fs.cp(path.join(repoRoot, 'icons', 'browser'), path.join(tempRoot, 'icons', 'browser'), { recursive: true })
    await fs.cp(
      path.join(repoRoot, 'templates', 'hosted-plugin-template'),
      path.join(tempRoot, 'plugins', 'sample-hosted'),
      { recursive: true },
    )
    await fs.copyFile(
      path.join(repoRoot, 'templates', 'hosted-plugin-template', 'icon.svg'),
      path.join(tempRoot, 'icons', 'sample-hosted.svg'),
    )

    const hostedEntry = {
      schemaVersion: 1,
      id: 'sample-hosted',
      name: 'Sample Hosted Plugin',
      summary: 'A self-contained skill plugin hosted inside the marketplace repo.',
      description: 'Tests deterministic zip bundling, sha256 verification, and hosted SVG icons.',
      category: 'productivity-collab',
      featured: true,
      capabilities: ['Skill'],
      authMode: 'none',
      authBadge: '免登录 · 技能包',
      author: 'HongBaoShu',
      homepageUrl: 'https://github.com/StarSkyChiba638/HongBaoShu-Plugin-Marketplace',
      repositoryUrl: 'https://github.com/StarSkyChiba638/HongBaoShu-Plugin-Marketplace',
      source: {
        kind: 'hosted-plugin',
        directory: 'plugins/sample-hosted',
      },
      packageIds: ['example-community-helper'],
      iconUrl: 'icons/sample-hosted.svg',
      iconAccent: '#C2410C',
      i18n: {
        'en-US': {
          authBadge: 'No Sign-In · Skill Pack',
        },
      },
    }
    await fs.writeFile(
      path.join(tempRoot, 'entries', 'sample-hosted.json'),
      `${JSON.stringify(hostedEntry, null, 2)}\n`,
      'utf8',
    )

    const outA = path.join(tempRoot, 'dist-a')
    const outB = path.join(tempRoot, 'dist-b')
    const baseUrl = 'https://starskychiba638.github.io/HongBaoShu-Plugin-Marketplace'
    const buildA = await buildMarketplaceCatalog({ root: tempRoot, outDir: outA, baseUrl })
    const browserCatalog = JSON.parse(await fs.readFile(path.join(outA, 'browser-extensions.v1.json'), 'utf8'))
    assert.ok(browserCatalog.entries.length > 0)
    for (const entry of browserCatalog.entries) {
      const png = await fs.readFile(path.join(tempRoot, 'icons', 'browser', entry.id + '.png'))
      assert.equal(entry.icon, 'data:image/png;base64,' + png.toString('base64'))
    }
    const buildB = await buildMarketplaceCatalog({ root: tempRoot, outDir: outB, baseUrl })

    assert.equal(buildA.packagedHostedPlugins.length, 1)
    assert.equal(
      buildA.packagedHostedPlugins[0].sha256,
      buildB.packagedHostedPlugins[0].sha256,
      'Hosted ZIP packaging must be bit-for-bit deterministic',
    )

    const compiledEntry = buildA.catalog.entries[0]
    assert.equal(compiledEntry.iconUrl, `${baseUrl}/icons/sample-hosted.svg`)
    assert.deepEqual(compiledEntry.source, {
      kind: 'zip',
      url: `${baseUrl}/packages/sample-hosted.zip`,
      sha256: buildA.packagedHostedPlugins[0].sha256,
    })

    const zipBytes = await fs.readFile(path.join(outA, 'packages', 'sample-hosted.zip'))
    const actualZipHash = createHash('sha256').update(zipBytes).digest('hex')
    assert.equal(actualZipHash, buildA.packagedHostedPlugins[0].sha256)

    const unzipped = parseZipEntries(zipBytes)
    assert.ok(unzipped.has('plugin.json'))
    assert.ok(unzipped.has('skills/example-helper/SKILL.md'))
    assert.equal(JSON.parse(unzipped.get('plugin.json')).name, 'example-community-helper')

    const shaFile = await fs.readFile(path.join(outA, 'catalog.v1.sha256'), 'utf8')
    assert.ok(shaFile.startsWith(`${buildA.catalogSha256}  catalog.v1.json`))
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true })
  }
})

test('preview server serves catalog.v1.json with ETag and 304 Not Modified support', async () => {
  const tempOut = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-mkt-preview-'))
  const preview = await startPreviewServer({ root: repoRoot, port: 0, outDir: tempOut })
  try {
    const first = await fetch(preview.catalogUrl)
    assert.equal(first.status, 200)
    const etag = first.headers.get('etag')
    assert.ok(etag, 'Response must include ETag header')
    const catalog = await first.json()
    assert.equal(catalog.schemaVersion, 1)
    assert.ok(catalog.entries.length >= 40)

    const second = await fetch(preview.catalogUrl, { headers: { 'If-None-Match': etag } })
    assert.equal(second.status, 304)
  } finally {
    await preview.close()
    await fs.rm(tempOut, { recursive: true, force: true })
  }
})
