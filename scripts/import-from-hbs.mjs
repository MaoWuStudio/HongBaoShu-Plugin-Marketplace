// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function extractObjectOrArrayLiteral(source, anchorRegex, openChar, closeChar) {
  const match = anchorRegex.exec(source)
  if (!match) {
    throw new Error(`Anchor not found: ${anchorRegex}`)
  }
  const start = source.indexOf(openChar, match.index + match[0].length - 1)
  if (start < 0) {
    throw new Error(`Opening "${openChar}" not found after ${anchorRegex}`)
  }

  let depth = 0
  let inString = null
  let inLineComment = false
  let inBlockComment = false

  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1]

    if (inLineComment) {
      if (ch === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i++
      }
      continue
    }
    if (inString) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === inString) inString = null
      continue
    }

    if (ch === '/' && next === '/') {
      inLineComment = true
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i++
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch
      continue
    }
    if (ch === openChar) depth++
    else if (ch === closeChar) {
      depth--
      if (depth === 0) {
        return source.slice(start, i + 1)
      }
    }
  }
  throw new Error(`Unclosed "${openChar}" for ${anchorRegex}`)
}

function translateText(text, zhToEn) {
  if (typeof text !== 'string') return undefined
  const hit = zhToEn.get(text)
  return hit && hit !== text ? hit : undefined
}

function buildEnglishI18n(entry, zhToEn) {
  const en = {}
  const authBadge = translateText(entry.authBadge, zhToEn)
  if (authBadge) en.authBadge = authBadge

  const prerequisiteNote = translateText(entry.prerequisiteNote, zhToEn)
  if (prerequisiteNote) en.prerequisiteNote = prerequisiteNote

  if (entry.credentialSetup) {
    const label = translateText(entry.credentialSetup.label, zhToEn)
    const hint = translateText(entry.credentialSetup.hint, zhToEn)
    if (label || hint) {
      en.credentialSetup = {
        ...(label ? { label } : {}),
        ...(hint ? { hint } : {}),
      }
    }
  }

  if (Array.isArray(entry.examplePrompts)) {
    const mapped = entry.examplePrompts.map(item => translateText(item, zhToEn) ?? item)
    if (mapped.some((item, idx) => item !== entry.examplePrompts[idx])) {
      en.examplePrompts = mapped
    }
  }

  if (Array.isArray(entry.includedItems)) {
    const mapped = entry.includedItems.map(item => ({
      label: translateText(item.label, zhToEn) ?? item.label,
      detail: translateText(item.detail, zhToEn) ?? item.detail,
    }))
    if (mapped.some((item, idx) => item.label !== entry.includedItems[idx].label || item.detail !== entry.includedItems[idx].detail)) {
      en.includedItems = mapped
    }
  }

  if (Array.isArray(entry.highlightedTools)) {
    const mapped = entry.highlightedTools.map(tool => ({
      name: translateText(tool.name, zhToEn) ?? tool.name,
      summary: translateText(tool.summary, zhToEn) ?? tool.summary,
      ...(tool.example !== undefined
        ? { example: translateText(tool.example, zhToEn) ?? tool.example }
        : {}),
    }))
    if (
      mapped.some((tool, idx) => (
        tool.name !== entry.highlightedTools[idx].name
        || tool.summary !== entry.highlightedTools[idx].summary
        || tool.example !== entry.highlightedTools[idx].example
      ))
    ) {
      en.highlightedTools = mapped
    }
  }

  return Object.keys(en).length > 0 ? { 'en-US': en } : undefined
}

async function main() {
  const args = process.argv.slice(2)
  const hbsIdx = args.indexOf('--hbs-repo')
  const hbsRepo = hbsIdx >= 0 && args[hbsIdx + 1]
    ? path.resolve(args[hbsIdx + 1])
    : path.resolve(repoRoot, '..', 'HongBaoShu')

  const catalogFile = path.join(hbsRepo, 'shared', 'extensions', 'pluginMarketplaceCatalog.ts')
  const messagesFile = path.join(hbsRepo, 'shared', 'i18n', 'catalogs', 'marketplaceCatalogMessages.ts')

  const [catalogSrc, messagesSrc] = await Promise.all([
    fs.readFile(catalogFile, 'utf8'),
    fs.readFile(messagesFile, 'utf8'),
  ])

  const catalogArrayLiteral = extractObjectOrArrayLiteral(
    catalogSrc,
    /export const PLUGIN_MARKETPLACE_CATALOG\s*:\s*readonly\s+PluginMarketplaceCatalogEntry\[\]\s*=\s*\[/u,
    '[',
    ']',
  )
  const messagesObjectLiteral = extractObjectOrArrayLiteral(
    messagesSrc,
    /const messages\s*:\s*Readonly<Record<string,\s*readonly\s*\[string,\s*string\]>>\s*=\s*\{/u,
    '{',
    '}',
  )

  const rawCatalog = vm.runInNewContext(`(${catalogArrayLiteral})`)
  const rawMessages = vm.runInNewContext(`(${messagesObjectLiteral})`)

  const zhToEn = new Map([
    ['MCP 服务', 'MCP Service'],
    ['技能', 'Skill'],
    ['应用', 'App'],
    ['主题', 'Theme'],
  ])
  for (const pair of Object.values(rawMessages)) {
    if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
      zhToEn.set(pair[1], pair[0])
    }
  }

  const entriesDir = path.join(repoRoot, 'entries')
  await fs.mkdir(entriesDir, { recursive: true })

  let translatedEntries = 0
  for (let i = 0; i < rawCatalog.length; i++) {
    const raw = rawCatalog[i]
    const i18n = buildEnglishI18n(raw, zhToEn)
    if (i18n) translatedEntries++
    const normalized = {
      schemaVersion: 1,
      id: raw.id,
      order: i + 1,
      name: raw.name,
      summary: raw.summary,
      description: raw.description,
      category: raw.category,
      ...(raw.featured !== undefined ? { featured: raw.featured } : {}),
      capabilities: raw.capabilities,
      authMode: raw.authMode,
      authBadge: raw.authBadge,
      ...(raw.prerequisiteNote !== undefined ? { prerequisiteNote: raw.prerequisiteNote } : {}),
      ...(raw.credentialSetup !== undefined ? { credentialSetup: raw.credentialSetup } : {}),
      ...(raw.examplePrompts !== undefined ? { examplePrompts: raw.examplePrompts } : {}),
      ...(raw.includedItems !== undefined ? { includedItems: raw.includedItems } : {}),
      ...(raw.highlightedTools !== undefined ? { highlightedTools: raw.highlightedTools } : {}),
      author: raw.author,
      homepageUrl: raw.homepageUrl,
      repositoryUrl: raw.repositoryUrl,
      source: raw.source,
      ...(raw.pluginName !== undefined ? { pluginName: raw.pluginName } : {}),
      packageIds: raw.packageIds,
      ...(raw.mcpOverrides !== undefined ? { mcpOverrides: raw.mcpOverrides } : {}),
      ...(raw.companionMcp !== undefined ? { companionMcp: raw.companionMcp } : {}),
      iconGlyph: raw.iconGlyph,
      iconAccent: raw.iconAccent,
      ...(i18n ? { i18n } : {}),
    }

    const outPath = path.join(entriesDir, `${raw.id}.json`)
    await fs.writeFile(outPath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  }

  console.log(`Exported ${rawCatalog.length} marketplace entries (${translatedEntries} with en-US i18n) to ${entriesDir}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
