// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildMarketplaceCatalog } from './build-catalog.mjs'
import { targetOf } from './lib/moderation.mjs'
import { repositoryOf } from './lib/hot.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const upstream = 'https://raw.githubusercontent.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/'
const baseUrl = upstream + 'catalog-dist'

async function anonymous(url) {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-store' })
  if (!response.ok) throw Error(url + ' returned HTTP ' + response.status)
  return response.text()
}

// Never use the workflow token or follow a URL from a marketplace submission.
export async function verifyPublicCatalog(expected, read = anonymous) {
  const files = ['manifest.json', 'catalog.v1.json', 'catalog.v1.sha256', 'hot.v1.json',
    'browser-extensions.v1.json', 'moderation-targets.v1.json', 'revocations.v1.json']
  const [meta, raw, digest, ranks, extensions, targets, ledger] = await Promise.all(
    files.map(file => read(baseUrl + '/' + file)))
  const manifest = JSON.parse(meta)
  const catalog = JSON.parse(raw)
  const hot = JSON.parse(ranks)
  const hash = createHash('sha256').update(raw).digest('hex')
  assert.equal(manifest.sha256, hash)
  assert.equal(digest.trim(), hash + '  catalog.v1.json')
  assert.equal(manifest.sourceCommit, expected.catalog.sourceCommit)
  assert.equal(manifest.entryCount, expected.catalog.entries.length)
  assert.equal(manifest.catalogFile, 'catalog.v1.json')
  assert.equal(manifest.generatedAt, catalog.generatedAt)
  assert.equal(hot.schemaVersion, 1)
  const byId = new Map(expected.catalog.entries.map(entry => [entry.id, entry]))
  const positions = new Map()
  for (const [index, row] of hot.entries.entries()) {
    assert(byId.has(row.id) && !positions.has(row.id), 'Invalid ranked entry')
    assert.equal(row.repository, repositoryOf(byId.get(row.id)))
    assert(Number.isFinite(row.score) && (!index || row.score <= hot.entries[index - 1].score))
    positions.set(row.id, index + 1)
  }
  const entries = expected.catalog.entries.map(entry =>
    positions.has(entry.id) ? { ...entry, hotRank: positions.get(entry.id) } : entry)
  assert.deepEqual(catalog, { ...expected.catalog, generatedAt: manifest.generatedAt, entries })
  assert.deepEqual(JSON.parse(targets), Object.fromEntries(entries.map(entry => [entry.id, targetOf(entry)])))
  const local = async file => JSON.parse(await fs.readFile(path.join(expected.outDir, file), 'utf8'))
  assert.deepEqual(JSON.parse(extensions), await local('browser-extensions.v1.json'))
  const revocations = await local('revocations.v1.json')
  assert.deepEqual(JSON.parse(ledger), revocations)
  assert.deepEqual(JSON.parse(await read(upstream + 'main/moderation/revocations.v1.json')), revocations)
  return { revision: catalog.sourceCommit, entries: entries.length, ranked: positions.size,
    browserExtensions: JSON.parse(extensions).entries.length, moderationSerial: revocations.serial, hash }
}

async function check() {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hbs-market-public-'))
  try {
    const expected = await buildMarketplaceCatalog({ root, outDir, baseUrl, release: true })
    assert(expected.catalog.sourceCommit && expected.catalog.sourceCommit === process.env.GITHUB_SHA)
    // Raw files can take a few minutes to become readable after a visibility change.
    for (const wait of [0, 10, 30, 60, 120]) {
      if (wait) await delay(wait * 1000)
      try {
        console.log('Anonymous marketplace check passed', await verifyPublicCatalog(expected))
        return
      } catch (error) {
        if (wait === 120) throw error
        console.warn('Waiting for public catalog propagation:', error.message.split('\n')[0])
      }
    }
  } finally {
    await fs.rm(outDir, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await check()
