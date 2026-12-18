// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import { ALLOWED_AUTH_MODES, ALLOWED_CAPABILITIES } from './schema.mjs'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const compatibleManifests = [
  '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json',
  '.github/plugin/plugin.json', '.plugin/plugin.json',
]

export function manifestPath(files, previous) {
  if (files.has('plugin.json')) return 'plugin.json'
  if (previous) return compatibleManifests.find(name => files.has(name))
}

export function packagePath(value) {
  if (!nonempty(value) || /[:\\\0]/u.test(value)) return null
  const rel = value.replace(/^\.\//u, '')
  return rel.split('/').some(part => !part || part === '.' || part === '..') ? null : rel
}

function sameTags(a, b) {
  return Array.isArray(a) && new Set(a).size === a.length && a.length === b.length && b.every(tag => a.includes(tag))
}

// Inputs are static JSON and a map of files relative to the selected plugin
// directory. No path declared by a publisher is used for a filesystem read.
export function inspectManifest({ manifest, metadata, files, path, previous, identity, layout }) {
  if (!record(manifest) || !record(metadata)) return { reason: 'invalid-json' }
  const { name, version, description } = manifest
  const versionOptional = layout?.collection && version === undefined
  if (!nonempty(name) || (!versionOptional && !nonempty(version)) || !nonempty(description)
      || (!previous && !/^[a-z0-9][a-z0-9-]{1,62}$/u.test(name))) return { reason: 'needs-manifest-review' }
  if (previous && !previous.packageIds.some(id => id.toLowerCase() === name.toLowerCase())) {
    return { reason: 'package-identity-changed' }
  }
  const hbs = manifest.extensions?.['com.hongbaoshu']
  if ((!previous || hbs !== undefined) && hbs?.schemaVersion !== 1) return { reason: 'needs-compatibility-review' }
  const githubIdentity = createHash('sha256').update(JSON.stringify([
    identity.repositoryId, identity.ownerId, identity.repository, previous?.source.subdirectory ?? '',
    path, name, manifest.author ?? null, hbs?.schemaVersion ?? null,
    ...(layout ? [layout.index, layout.directory, layout.owner, layout.name] : []),
  ])).digest('hex')
  if (previous?.githubIdentity && previous.githubIdentity !== githubIdentity) {
    return { reason: 'upstream-identity-changed' }
  }

  const tags = new Set()
  const references = new Set()
  function track(value) {
    const file = packagePath(value)
    if (!file || !files.has(file)) return false
    references.add(file)
    return true
  }
  const names = [...files.keys()]
  if (names.some(p => /^skills\/.*\/SKILL\.md$/iu.test(p))) tags.add('Skill')
  if (manifest.skills !== undefined) {
    const dirs = Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills]
    for (const value of dirs) {
      const dir = packagePath(typeof value === 'string' ? value.replace(/\/$/u, '') : null)
      if (!dir || !names.some(p => (p === dir || p.startsWith(dir + '/')) && /(^|\/)SKILL\.md$/iu.test(p))) {
        return { reason: 'unverified-skill-reference' }
      }
      tags.add('Skill')
    }
  }
  if (manifest.mcpServers || ['.mcp.json', 'mcp.json', 'mcp_config.json'].some(p => files.has(p))) tags.add('MCP')
  if (typeof manifest.mcpServers === 'string' && !track(manifest.mcpServers)) return { reason: 'unverified-mcp-reference' }

  const groups = [hbs?.contributes, hbs].filter(group => group !== undefined)
  for (const group of groups) {
    if (!record(group)) return { reason: 'invalid-contributions' }
    for (const [key, tag, field] of [
      ['promptModules', '提示词', 'path'], ['agents', '提示词', 'entry'], ['sessionProfiles', '提示词'],
      ['apps', '应用'], ['themes', '主题'], ['languagePacks', '语言包'], ['providerAdapters', '渠道适配'],
    ]) {
      if (group[key] === undefined) continue
      if (!Array.isArray(group[key])) return { reason: 'invalid-contributions' }
      for (const component of group[key]) {
        if (!record(component)) return { reason: 'invalid-contributions' }
        if (field && !track(component[field])) return { reason: 'unverified-prompt-reference' }
        if (key === 'apps' && component.entry !== undefined && !track(component.entry)) return { reason: 'unverified-app-reference' }
        tags.add(tag)
      }
    }
    if (Array.isArray(group.hooks) && group.hooks.some(hook => hook?.type === 'prompt')) tags.add('提示词')
  }

  // Publisher suggestions must describe the package itself. A companion
  // connection supplied separately by the market is part of the installed set.
  if (Object.hasOwn(metadata, 'capabilities') && !sameTags(metadata.capabilities, [...tags])) {
    return { reason: 'capability-conflict' }
  }
  if (previous?.companionMcp?.length) tags.add('MCP')
  const capabilities = [...tags]
  if (capabilities.some(tag => !ALLOWED_CAPABILITIES.has(tag))
    || (previous && !sameTags(previous.capabilities, capabilities))) {
    return { reason: 'capability-conflict' }
  }
  const authMode = metadata.authMode ?? previous?.authMode
  if (authMode !== undefined && (!ALLOWED_AUTH_MODES.has(authMode) || (previous && authMode !== previous.authMode))) {
    return { reason: 'authentication-conflict' }
  }
  const listing = { name: hbs?.displayName ?? name, description, capabilities }
  for (const key of ['summary', 'category', 'authMode', 'authBadge']) {
    if (Object.hasOwn(metadata, key)) listing[key] = metadata[key]
  }
  return { info: { packageId: name, version, manifestSha: files.get(path).sha, githubIdentity, listing }, references }
}
