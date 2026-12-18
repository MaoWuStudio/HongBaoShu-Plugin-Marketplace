// SPDX-License-Identifier: MPL-2.0

// Maintainer-owned identity records. A verified owner is not a review of the
// code, the release, or the permissions requested by a plugin.
const origins = new Map([
  ['android-cli', ['android/android-cli-plugin', 1422483245, 32689599]],
  ['anthropic-skills', ['anthropics/skills', 1061953414, 76263028]],
  ['supabase', ['supabase/agent-skills', 1135501937, 54469796]],
])

export function publisherStatus(id, { repository, repositoryId, ownerId }) {
  const expected = origins.get(id)
  if (expected) {
    const [slug, repo, owner] = expected
    return repository === slug && repositoryId === repo && ownerId === owner ? 'verified' : 'changed'
  }
  if (repository.startsWith('maowustudio/') && ownerId === 369803196) return 'first-party'
  return 'community'
}
