// SPDX-License-Identifier: MPL-2.0
import { MARKET } from './submissions.mjs'

// No user-controlled host, credentials on redirects or retry of non-idempotent requests.
export function marketGitHub({ readToken, writeToken, request = fetch }) {
  async function call(path, method = 'GET', body, allowMissing = false) {
    const response = await request('https://api.github.com/repos/' + MARKET + (path ? '/' + path : ''), {
      method, redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + (method === 'GET' ? readToken : writeToken),
        Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (allowMissing && response.status === 404) return null
    if (!response.ok) throw new Error('GitHub request failed: ' + response.status)
    return response.json()
  }

  async function list(path, field) {
    const items = []
    for (let page = 1; ; page++) {
      const result = await call(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page)
      const rows = field ? result[field] : result
      if (!Array.isArray(rows)) throw new Error('Missing GitHub list')
      items.push(...rows)
      if (rows.length < 100) {
        if (field && items.length !== result.total_count) throw new Error('Incomplete GitHub list')
        return items
      }
    }
  }

  return {
    repository: () => call(''),
    main: async () => (await call('git/ref/heads/main')).object.sha,
    open: () => list('pulls?state=open&base=main'),
    async admins() {
      const users = await list('collaborators?permission=admin')
      if (!users.length || users.some(user => !Number.isSafeInteger(user.id) || user.id <= 0
        || user.permissions?.admin !== true)) throw new Error('Unable to verify repository admins')
      return new Set(users.map(user => user.id))
    },
    pull: number => call('pulls/' + number),
    files: number => list('pulls/' + number + '/files'),
    reviews: number => list('pulls/' + number + '/reviews'),
    hasHistory: async branch => {
      const head = encodeURIComponent('MaoWuStudio:' + branch)
      const prs = await list('pulls?state=all&head=' + head)
      return prs.some(pr => pr.head.ref === branch && pr.head.repo?.full_name === MARKET)
    },
    async passed(number, head, branch) {
      const url = 'actions/workflows/pr-check.yml/runs?event=pull_request&head_sha=' + head
      const runs = await list(url, 'workflow_runs')
      const run = runs.filter(r => r.event === 'pull_request' && r.head_sha === head && r.head_branch === branch
        && r.head_repository?.full_name === MARKET && r.pull_requests?.some(pr => pr.number === number))
        .sort((a, b) => b.id - a.id)[0]
      if (run?.status !== 'completed' || run.conclusion !== 'success') return false
      const checks = await list('commits/' + head + '/check-runs?filter=latest', 'check_runs')
      if (!checks.length || checks.some(c => c.status !== 'completed' || c.conclusion !== 'success')) return false
      const status = await call('commits/' + head + '/status')
      return status.total_count === 0 || status.state === 'success'
    },
    async submit(plan, main) {
      const parent = await call('git/commits/' + main)
      const tree = await call('git/trees', 'POST', {
        base_tree: parent.tree.sha,
        tree: [{ path: plan.path, mode: '100644', type: 'blob', content: plan.content }],
      })
      const ref = await call('git/ref/heads/' + plan.branch, 'GET', undefined, true)
      if (ref) {
        // Recover a create-ref success followed by a failed create-PR request.
        const commit = await call('git/commits/' + ref.object.sha)
        if (commit.tree.sha !== tree.sha || commit.parents.length !== 1 || commit.parents[0].sha !== main) {
          throw new Error('Unexpected pre-existing branch')
        }
      } else {
        const commit = await call('git/commits', 'POST', { message: plan.title, tree: tree.sha, parents: [main] })
        await call('git/refs', 'POST', { ref: 'refs/heads/' + plan.branch, sha: commit.sha })
      }
      return call('pulls', 'POST', { head: plan.branch, base: 'main', title: plan.title, body: plan.body })
    },
    merge: (number, head) => call('pulls/' + number + '/merge', 'PUT', { sha: head, merge_method: 'squash' }),
  }
}
