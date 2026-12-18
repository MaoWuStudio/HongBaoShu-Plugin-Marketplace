// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { github } from './discover.mjs'
import { MARKET } from './lib/submissions.mjs'
import { checkPublication, summarizeHealth } from './lib/health.mjs'
import { loadModeration } from './lib/moderation.mjs'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { repositoryOf } from './lib/hot.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const prefix = 'repos/' + MARKET + '/'
const dir = path.join(root, '.tmp/discovery')
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'))
async function output(name, result) {
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, name + '.json'), JSON.stringify(result, null, 2) + '\n')
}

export async function previousEntries(request) {
  const refs = await request(prefix + 'git/matching-refs/heads/catalog-dist')
  if (!Array.isArray(refs)) throw new Error('Cannot read distribution refs')
  const ref = refs.find(item => item.ref === 'refs/heads/catalog-dist')
  if (!ref) return []
  if (!/^[a-f0-9]{40}$/u.test(ref.object.sha)) throw new Error('Invalid prior publication')
  let file = await request(prefix + 'contents/catalog.v1.json?ref=' + ref.object.sha)
  if (!file.content && /^[a-f0-9]{40}$/u.test(file.sha)) file = await request(prefix + 'git/blobs/' + file.sha)
  if (file.encoding !== 'base64' || !file.content) throw new Error('Incomplete prior publication')
  const previous = JSON.parse(Buffer.from(file.content, 'base64'))
  if (previous.schemaVersion !== 1 || !Array.isArray(previous.entries)) throw new Error('Unknown prior publication format')
  return previous.entries
}

export async function collectMetrics(entries, request) {
  const names = [...new Set(entries.map(repositoryOf).filter(Boolean))]
  const repositories = []
  for (let index = 0; index < names.length; index += 25) {
    const batch = names.slice(index, index + 25)
    const query = '{ ' + batch.map((repo, i) => {
      const [owner, name] = repo.split('/')
      return 'r' + i + ':repository(owner:' + JSON.stringify(owner) + ',name:' + JSON.stringify(name)
        + '){nameWithOwner isPrivate isArchived stargazerCount forkCount pushedAt}'
    }).join(' ') + ' }'
    try {
      const response = await request('graphql', { query })
      batch.forEach((repository, i) => {
        const row = response.data?.['r' + i]
        if (row?.isPrivate !== false || row.isArchived !== false || row.nameWithOwner.toLowerCase() !== repository) return
        repositories.push({ repository, stars: row.stargazerCount, forks: row.forkCount, pushedAt: row.pushedAt })
      })
    } catch { console.warn('::warning::Optional popularity metrics unavailable for a batch') }
  }
  return { schemaVersion: 1, observedAt: new Date().toISOString(), repositories }
}

async function monitor() {
  const pulls = []
  for (let page = 1; ; page++) {
    const batch = await github(prefix + 'pulls?state=open&base=main&per_page=100&page=' + page)
    if (!Array.isArray(batch)) throw new Error('Incomplete review queue')
    pulls.push(...batch)
    if (batch.length < 100) break
  }
  const runs = {}
  for (const workflow of ['discover', 'moderation', 'publish-catalog']) {
    try {
      runs[workflow] = (await github(prefix + 'actions/workflows/' + workflow + '.yml/runs?branch=main&status=completed&per_page=10')).workflow_runs
    } catch { runs[workflow] = null }
  }
  const review = await read(path.join(dir, 'review.json')).catch(() => null)
  const health = summarizeHealth({ review, pulls, runs })
  await output('health', health)
  for (const alert of health.alerts) console.warn('::warning::' + alert)
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, [
      '## Marketplace health', '', 'Pending PRs ' + health.pending.length, 'Candidates ' + health.candidates,
      'Scan errors ' + health.scanErrors, ...health.alerts.map(alert => '- ' + alert), '',
    ].join('\n'))
  }
}

async function main(command) {
  if (command === 'monitor') return monitor()
  if (command === 'metrics') {
    const catalog = await loadAndValidateMarketplace(root)
    if (!catalog.ok) throw new Error('Invalid marketplace')
    return output('release-metrics', await collectMetrics(catalog.entries, github))
  }
  if (command !== 'guard') throw new Error('Unknown operation')
  const before = await previousEntries(github)
  const next = await read(path.join(root, 'dist/catalog.v1.json'))
  const confirmed = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' && process.env.GITHUB_SHA
    && process.env.CONFIRM_DROP_SHA === process.env.GITHUB_SHA
  const stats = checkPublication(before, next.entries, await loadModeration(root),
    Number(process.env.HBS_MAX_DROP_PERCENT || '20'), Boolean(confirmed))
  if (stats.missing.length) console.warn('::warning::Unexpected removals: ' + stats.missing.length)
  console.log('Catalog counts', stats.previous, '→', stats.current, 'intentional restrictions', stats.restricted)
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main(process.argv[2])
