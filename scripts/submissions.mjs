// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { github } from './discover.mjs'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { marketGitHub } from './lib/market-github.mjs'
import { MARKET, reconcile } from './lib/submissions.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function runLive(env, request = fetch) {
  const submit = env.HBS_AUTO_PR === 'true'
  const merge = env.HBS_AUTO_MERGE === 'true'
  if (!submit && !merge) return []
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== MARKET || env.GITHUB_REF !== 'refs/heads/main'
    || !['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
    || env.GITHUB_WORKFLOW_REF !== MARKET + '/.github/workflows/discover.yml@refs/heads/main'
    || !env.GH_TOKEN || !env.HBS_MARKET_TOKEN || !/^[\w-]+$/u.test(env.HBS_BOT_SLUG ?? '')) {
    throw new Error('Submission writes require the official main discovery workflow')
  }
  const api = marketGitHub({ readToken: env.GH_TOKEN, writeToken: env.HBS_MARKET_TOKEN, request })
  const repo = await api.repository()
  if (repo.private !== false || repo.visibility !== 'public' || repo.full_name !== MARKET
    || repo.default_branch !== 'main' || repo.archived !== false || repo.disabled !== false) {
    throw new Error('Repository is not public and active on main')
  }
  const bot = await github('users/' + env.HBS_BOT_SLUG + '%5Bbot%5D')
  if (bot.type !== 'Bot' || bot.login !== env.HBS_BOT_SLUG + '[bot]') throw new Error('Unexpected bot identity')
  const validation = await loadAndValidateMarketplace(root)
  if (!validation.ok) throw new Error('Invalid marketplace')
  const review = JSON.parse(await fs.readFile(path.join(root, '.tmp/discovery/review.json'), 'utf8'))
  const settings = { submit, merge, base: env.GITHUB_SHA, botId: bot.id, reviewerId: Number(env.HBS_REVIEWER_ID) }
  return reconcile({ review, entries: validation.entries, root, read: github, api, settings })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await runLive(process.env)
  console.log(JSON.stringify(results, null, 2))
  if (results.some(r => r.status === 'error')) process.exitCode = 1
}
