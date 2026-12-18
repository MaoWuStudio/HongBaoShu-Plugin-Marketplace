// SPDX-License-Identifier: MPL-2.0
import { manifestPath, packagePath } from './plugin-review.mjs'

// Match the desktop resolver's precedence. Only previously cataloged sources
// can use an ecosystem index. Topic submissions still require root plugin.json.
const indexes = [
  '.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json',
  '.cursor-plugin/marketplace.json', '.github/plugin/marketplace.json',
]
const record = value => value && typeof value === 'object' && !Array.isArray(value)

function localDirectory(source) {
  if (record(source)) {
    if (source.url !== undefined || source.repository !== undefined || source.repo !== undefined
      || (source.source !== undefined && source.source !== 'local')) return null
    source = source.path ?? source.subdirectory
  }
  if (source === './' || source === '.') return ''
  if (typeof source !== 'string') return null
  return packagePath(source.replace(/\/$/u, ''))
}

export function resolveLayout(files, previous, identity, json) {
  const direct = manifestPath(files, previous)
  if (direct) return { files, path: direct, manifest: json(direct), prefix: '' }
  const index = previous && indexes.find(name => files.has(name))
  if (!index) return { reason: 'missing-regular-plugin-json' }
  const doc = json(index)
  if (!record(doc) || !Array.isArray(doc.plugins) || !doc.plugins.length || files.has('.hbs/extension.json')) {
    return { reason: 'invalid-marketplace-index' }
  }
  const groups = new Map()
  for (const plugin of doc.plugins) {
    const directory = localDirectory(plugin?.source)
    if (directory === null || typeof plugin?.name !== 'string' || !plugin.name.trim()
      || groups.has(plugin.name.toLowerCase())) return { reason: 'invalid-marketplace-index' }
    groups.set(plugin.name.toLowerCase(), directory)
  }
  const selected = previous.source.plugin ?? previous.pluginName
  const directories = new Set(groups.values())
  const directory = selected ? groups.get(selected.toLowerCase())
    : directories.size === 1 ? groups.values().next().value : undefined
  if (directory === undefined) return { reason: 'ambiguous-marketplace-plugin' }
  const layout = { index, directory, owner: doc.owner ?? null, name: doc.name }
  const prefix = directory ? directory + '/' : ''
  if (directory) {
    const scoped = new Map()
    for (const [name, file] of files) {
      if (name.startsWith(prefix)) scoped.set(name.slice(prefix.length), file)
    }
    const path = manifestPath(scoped, previous)
    if (!path || scoped.has('.hbs/extension.json')) return { reason: 'missing-regular-plugin-json' }
    const manifest = json(prefix + path)
    if (!record(manifest) || typeof manifest.name !== 'string'
      || (selected && selected.toLowerCase() !== manifest.name.toLowerCase())
      || groups.get(manifest.name.toLowerCase()) !== directory) return { reason: 'package-identity-changed' }
    // A competing standard package could change which payload the desktop selects.
    const standard = 'plugins/agent-plugins/' + manifest.name
    if (standard !== directory && files.has(standard + '/plugin.json')) return { reason: 'ambiguous-marketplace-plugin' }
    return { files: scoped, path, manifest, prefix, layout }
  }

  // Shared-root skill collections install as one bundle. Include every group
  // and check that each declared skill is actually present in that root.
  if (directories.size !== 1 || !previous.packageIds.includes(doc.name) || files.has('SKILL.md')
    || [...files.keys()].some(name => /^plugins\/agent-plugins\/[^/]+\/plugin\.json$/u.test(name))) {
    return { reason: 'ambiguous-marketplace-plugin' }
  }
  const skills = new Set()
  for (const plugin of doc.plugins) {
    if (!Array.isArray(plugin.skills) || !plugin.skills.length) return { reason: 'unverified-skill-reference' }
    for (const raw of plugin.skills) {
      const folder = packagePath(raw)
      if (!folder || !/^skills\/[^/]+$/u.test(folder) || !files.has(folder + '/SKILL.md')) {
        return { reason: 'unverified-skill-reference' }
      }
      skills.add(folder)
    }
  }
  const pkg = files.has('package.json') ? json('package.json') : {}
  if (!record(pkg)) return { reason: 'invalid-json' }
  // The index version describes the collection, not the installed package.
  const manifest = {
    name: pkg.name ?? identity.repository.replace('/', '.'),
    version: pkg.version,
    description: pkg.description ?? doc.metadata?.description,
    author: pkg.author ?? doc.owner,
    skills: [...skills],
  }
  return { files, path: index, manifest, prefix, layout: { ...layout, collection: true } }
}
