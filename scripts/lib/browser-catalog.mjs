// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'

export const BROWSER_SHELVES = {
  'adblock-privacy': '广告拦截与隐私',
  'userscripts-automation': '用户脚本与自动化',
  'appearance-styling': '网页深色与样式',
  'clipping-reading': '网页剪藏与阅读',
  'translation-productivity': '翻译与效率',
  'devtools-network': '前端与开发调试',
}

const validEntry = (value) => {
  if (!value || typeof value !== 'object') return false
  const entry = value
  const source = entry.source
  return typeof entry.id === 'string' && /^[a-z0-9][a-z0-9-]*$/u.test(entry.id)
    && ['name', 'author', 'summary', 'license'].every(key => typeof entry[key] === 'string' && entry[key].trim())
    && (entry.summaryEn === undefined || typeof entry.summaryEn === 'string')
    && (entry.featured === undefined || typeof entry.featured === 'boolean')
    && typeof entry.category === 'string' && Object.hasOwn(BROWSER_SHELVES, entry.category)
    && (entry.knownExtensionIds === undefined || (Array.isArray(entry.knownExtensionIds)
      && entry.knownExtensionIds.every(id => typeof id === 'string' && /^[a-p]{32}$/u.test(id))))
    && source?.kind === 'github-release' && typeof source.repository === 'string'
    && /^[\w-]+\/[\w-][\w.-]*$/u.test(source.repository)
    && typeof source.assetPattern === 'string' && /^[\w.-]+(?:\*[\w.-]*)?\.zip$/u.test(source.assetPattern)
}

export function parseBrowserCatalog(raw) {
  if (!raw || typeof raw !== 'object' || !('schemaVersion' in raw) || raw.schemaVersion !== 1
    || !('entries' in raw) || !Array.isArray(raw.entries)) throw new Error('浏览器扩展目录格式无效。')
  const seen = new Set()
  const warnings = []
  const entries = []
  for (const [index, entry] of raw.entries.entries()) {
    if (!validEntry(entry) || seen.has(entry.id)) {
      warnings.push('Invalid browser extension entry #' + index)
      continue
    }
    seen.add(entry.id)
    entries.push(entry)
  }
  if (!entries.length) throw new Error('浏览器扩展目录没有有效条目。')
  return { document: { schemaVersion: 1, entries }, warnings, skippedCount: warnings.length }
}

export async function readBrowserCatalog(root) {
  const raw = JSON.parse(await fs.readFile(path.join(root, 'browser-extensions.v1.json'), 'utf8'))
  const { document, warnings } = parseBrowserCatalog(raw)
  if (warnings.length) throw new Error(warnings.join('\n'))
  return document
}
