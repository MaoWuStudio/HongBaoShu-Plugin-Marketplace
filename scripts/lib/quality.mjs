// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const digest = text => createHash('sha256').update(text).digest('hex')
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const ignored = new Set(['id', 'name', 'title', 'description', 'displayName', 'icon', 'version', 'author', 'label', 'summary'])
const placeholder = /^(?:(?:todo|tbd|fixme|placeholder|coming\s*soon|hello\s*world|lorem ipsum|待补充|待完善|待实现|占位(?:符)?|请在这里填写|暂无内容)[\s.,，。!！…_-]*)+$/iu
function body(value) {
  return value.normalize('NFKC').replace(/\r\n?/gu, '\n').replace(/[\p{Cf}\uFEFF]/gu, '').trim()
    .replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/u, '')
    .replace(/<!--[\s\S]*?-->/gu, '').replace(/^#{1,6}\s+.*$/gmu, '')
    .replace(/^[\s\x60*_#-]+|[\s\x60*_#-]+$/gu, '').replace(/\s+/gu, ' ').trim()
}
const exampleSkill = body(readFileSync(new URL('../../templates/hosted-plugin-template/skills/example-helper/SKILL.md', import.meta.url), 'utf8'))

function useful(value) {
  if (Array.isArray(value)) return value.some(useful)
  if (record(value)) return Object.entries(value).some(([k, v]) => !ignored.has(k) && useful(v))
  if (typeof value === 'string') return Boolean(body(value)) && !placeholder.test(body(value))
  return typeof value === 'boolean' || typeof value === 'number'
}

function hasService(value) {
  if (!record(value)) return false
  const servers = value.mcpServers ?? value.servers ?? value
  return record(servers) && Object.values(servers).some(server => record(server)
    && [server.command, server.url, server.httpUrl, server.serverUrl].some(v => typeof v === 'string' && useful(v)))
}

// Never log a publisher's payload or execute a declared entry.
export function assessQuality(manifest, documents, references = new Set()) {
  const parts = []
  const hbs = manifest.extensions?.['com.hongbaoshu']
  const declared = new Set(references)
  const skillRoots = (Array.isArray(manifest.skills) ? manifest.skills : [manifest.skills])
    .filter(dir => typeof dir === 'string').map(dir => dir.replace(/^\.\//u, '').replace(/\/$/u, ''))
  const mcp = typeof manifest.mcpServers === 'string' ? manifest.mcpServers.replace(/^\.\//u, '') : undefined
  if (mcp) declared.add(mcp)
  if (manifest.mcpServers !== undefined && !mcp) {
    if (!hasService(manifest.mcpServers)) return { reason: 'quality:empty-mcp' }
    parts.push(JSON.stringify(manifest.mcpServers))
  }
  for (const group of [hbs?.contributes, hbs]) {
    if (!record(group)) continue
    for (const key of ['apps', 'themes', 'languagePacks', 'providerAdapters', 'sessionProfiles', 'promptModules', 'agents', 'hooks']) {
      if (!Array.isArray(group[key])) continue
      for (const component of group[key]) {
        if (!record(component) || !useful(component)) return { reason: 'quality:empty-component' }
        const file = ['apps', 'agents'].includes(key) ? component.entry : key === 'promptModules' ? component.path : undefined
        if (typeof file === 'string') declared.add(file.replace(/^\.\//u, ''))
        else parts.push(JSON.stringify(Object.fromEntries(Object.entries(component).filter(([name]) => !ignored.has(name)))))
      }
    }
  }
  for (const file of declared) if (!documents.has(file)) return { reason: 'quality:missing-content' }
  for (const [file, raw] of documents) {
    const service = file === mcp || /^(?:\.?mcp|mcp_config)\.json$/iu.test(file)
    const skill = /(^|\/)SKILL\.md$/iu.test(file) && (/^skills\//iu.test(file)
      || skillRoots.some(root => file === root || file.startsWith(root + '/')))
    if (!service && !declared.has(file) && !skill) continue
    const text = body(raw)
    if (!text || /^(?:\{\s*\}|\[\s*\]|null)$/iu.test(text)) return { reason: 'quality:empty-content' }
    if (placeholder.test(text)) return { reason: 'quality:placeholder' }
    if (service) {
      try { if (!hasService(JSON.parse(raw))) return { reason: 'quality:empty-mcp' } }
      catch { return { reason: 'quality:invalid-mcp' } }
    }
    parts.push(text)
  }
  if (!parts.length) return {}
  if (parts.length === 1 && parts[0] === exampleSkill) {
    return { reason: 'quality:unchanged-template' }
  }
  const payload = JSON.stringify(parts.sort())
  const shape = payload.toLowerCase().replaceAll(manifest.name.toLowerCase(), '<package>').replace(/\d+/gu, '#')
  return { qualityDigest: digest(payload), shape: digest(shape) }
}

export function isolateCopies(review, entries) {
  const catalog = new Map(entries.filter(e => e.qualityDigest).map(e => [e.qualityDigest, e.id]))
  const exact = new Map(), variations = new Map()
  for (const item of review.candidates) {
    if (!item.qualityDigest) continue
    const key = item.ownerId + '/' + item.shape
    exact.set(item.qualityDigest, (exact.get(item.qualityDigest) ?? 0) + 1)
    if (item.kind === 'new') variations.set(key, (variations.get(key) ?? 0) + 1)
  }
  review.candidates = review.candidates.filter(item => {
    const key = item.ownerId + '/' + item.shape
    delete item.shape
    const previous = catalog.get(item.qualityDigest)
    const duplicate = (previous && previous !== item.entryId) || exact.get(item.qualityDigest) > 1
    const similar = item.kind === 'new' && variations.get(key) > 1
    if (!duplicate && !similar) return true
    review.held.push({ ...item, reason: duplicate ? 'quality:duplicate-content' : 'quality:similar-batch' })
    return false
  })
}
