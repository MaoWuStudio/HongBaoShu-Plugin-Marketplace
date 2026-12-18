// SPDX-License-Identifier: MPL-2.0
import fs from 'node:fs/promises'
import path from 'node:path'
import { assessQuality } from './quality.mjs'
import { checkPluginText, needsPolicyReview, POLICY_HOLD } from './content-policy.mjs'

export const ALLOWED_CATEGORIES = new Set([
  'coding-dev-tools',
  'creative',
  'cloud-hosting',
  'productivity-collab',
  'appearance-themes', 'workbench-apps', 'prompts-personas', 'channels-automation',
])

export const ALLOWED_CAPABILITIES = new Set(['MCP', 'Skill', '应用', '主题', '皮肤', '语言包', '提示词', '渠道适配'])
export const ALLOWED_AUTH_MODES = new Set(['none', 'oauth', 'local-app', 'api-key'])
export const ALLOWED_STDIO_COMMANDS = new Set(['npx', 'uvx', 'node', 'python', 'python3'])
export const ALLOWED_ICON_EXTENSIONS = new Set(['.svg', '.png', '.webp', '.jpg', '.jpeg', '.avif', '.ico'])

const ENTRY_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/u
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/u
const SHA256_RE = /^[a-f0-9]{64}$/u
const HOSTED_DIR_RE = /^plugins\/[a-z0-9][a-z0-9-]{1,62}$/u
const LOCALE_KEY_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u
const DISALLOWED_HOST_RE = /^(?:localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[::1\])/iu
const MAX_HOSTED_PLUGIN_BYTES = 20 * 1024 * 1024
const MAX_HOSTED_PLUGIN_FILES = 500

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'id',
  'order',
  'name',
  'summary',
  'description',
  'category',
  'featured',
  'capabilities',
  'authMode',
  'authBadge',
  'prerequisiteNote',
  'credentialSetup',
  'examplePrompts',
  'includedItems',
  'highlightedTools',
  'author',
  'homepageUrl',
  'repositoryUrl',
  'githubIdentity', 'qualityDigest',
  'source',
  'pluginName',
  'packageIds',
  'mcpOverrides',
  'companionMcp',
  'iconGlyph',
  'iconUrl',
  'previewUrl',
  'iconAccent',
  'i18n',
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isNonEmptyString(value, maxLen = 4000) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen
}

export function validatePublicHttpsUrl(value, fieldName, errors) {
  if (!isNonEmptyString(value, 1000)) {
    errors.push(`${fieldName} must be a non-empty HTTPS URL`)
    return false
  }
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    errors.push(`${fieldName} is not a valid URL: ${value}`)
    return false
  }
  if (parsed.protocol !== 'https:') {
    errors.push(`${fieldName} must use https:// (got ${parsed.protocol})`)
    return false
  }
  if (parsed.username || parsed.password) {
    errors.push(`${fieldName} must not embed credentials`)
    return false
  }
  if (DISALLOWED_HOST_RE.test(parsed.hostname)) {
    errors.push(`${fieldName} must not point to a local or private network host: ${parsed.hostname}`)
    return false
  }
  return true
}

function validateSafeRelativeSubdir(value, fieldName, errors) {
  if (!isNonEmptyString(value, 240)) {
    errors.push(`${fieldName} must be a non-empty relative path`)
    return
  }
  if (value.includes('\\') || value.startsWith('/') || value.includes('\0')) {
    errors.push(`${fieldName} must be a POSIX relative path without leading slash: ${value}`)
    return
  }
  const segments = value.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..')) {
    errors.push(`${fieldName} contains disallowed path traversal segment: ${value}`)
  }
}

function validateMcpHttpDeclaration(decl, fieldName, errors) {
  if (!isPlainObject(decl)) {
    errors.push(`${fieldName} must be an object`)
    return
  }
  const allowed = new Set(['kind', 'serverKey', 'name', 'url', 'httpHeaders', 'authentication'])
  for (const key of Object.keys(decl)) {
    if (!allowed.has(key)) errors.push(`${fieldName}.${key} is not an allowed property`)
  }
  if (decl.kind !== 'mcp-http') errors.push(`${fieldName}.kind must be "mcp-http"`)
  if (!isNonEmptyString(decl.serverKey, 80)) errors.push(`${fieldName}.serverKey must be a non-empty string`)
  if (!isNonEmptyString(decl.name, 120)) errors.push(`${fieldName}.name must be a non-empty string`)
  validatePublicHttpsUrl(decl.url, `${fieldName}.url`, errors)
  if (decl.httpHeaders !== undefined) {
    if (!Array.isArray(decl.httpHeaders)) {
      errors.push(`${fieldName}.httpHeaders must be an array`)
    } else {
      decl.httpHeaders.forEach((header, idx) => {
        if (!isPlainObject(header) || !isNonEmptyString(header.key, 120) || typeof header.value !== 'string') {
          errors.push(`${fieldName}.httpHeaders[${idx}] must have non-empty key and string value`)
        }
      })
    }
  }
  if (decl.authentication !== undefined && !isPlainObject(decl.authentication)) {
    errors.push(`${fieldName}.authentication must be an object`)
  }
}

async function inspectHostedPluginDirectory(repoRoot, relativeDir, errors) {
  const fullDir = path.resolve(repoRoot, relativeDir)
  const resolvedRoot = path.resolve(repoRoot)
  if (!fullDir.startsWith(resolvedRoot + path.sep)) {
    errors.push(`source.directory escapes repository root: ${relativeDir}`)
    return
  }
  let stat
  try {
    stat = await fs.lstat(fullDir)
  } catch {
    errors.push(`source.directory does not exist: ${relativeDir}`)
    return
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    errors.push(`source.directory must be a regular directory: ${relativeDir}`)
    return
  }

  const manifestCandidates = [
    'plugin.json',
    '.hbs/extension.json',
    '.claude-plugin/plugin.json',
    '.codex-plugin/plugin.json',
    '.cursor-plugin/plugin.json',
  ]
  let foundManifest = null
  let manifest
  const documents = new Map()
  for (const rel of manifestCandidates) {
    const candidate = path.join(fullDir, ...rel.split('/'))
    try {
      const mStat = await fs.lstat(candidate)
      if (mStat.isFile() && !mStat.isSymbolicLink()) {
        foundManifest = candidate
        break
      }
    } catch {
      // continue
    }
  }
  if (!foundManifest) {
    errors.push(`hosted-plugin "${relativeDir}" must include plugin.json (Agent Plugins 1.0.0 manifest)`)
  } else {
    try {
      manifest = JSON.parse(await fs.readFile(foundManifest, 'utf8'))
      if (!isPlainObject(manifest) || !isNonEmptyString(manifest.name, 120)) {
        errors.push(`hosted-plugin "${relativeDir}" manifest must be a JSON object with a non-empty "name"`)
      }
    } catch (error) {
      errors.push(`hosted-plugin "${relativeDir}" manifest is invalid JSON: ${error.message}`)
    }
  }

  let totalFiles = 0
  let totalBytes = 0
  const walk = async (dir) => {
    const items = await fs.readdir(dir, { withFileTypes: true })
    for (const item of items) {
      const abs = path.join(dir, item.name)
      const itemStat = await fs.lstat(abs)
      if (itemStat.isSymbolicLink()) {
        errors.push(`hosted-plugin "${relativeDir}" must not contain symbolic links: ${path.relative(fullDir, abs)}`)
        continue
      }
      if (itemStat.isDirectory()) {
        if (item.name === 'node_modules' || item.name === '.git') {
          errors.push(`hosted-plugin "${relativeDir}" must not bundle ${item.name}`)
          continue
        }
        await walk(abs)
      } else if (itemStat.isFile()) {
        totalFiles++
        totalBytes += itemStat.size
        if (totalBytes <= MAX_HOSTED_PLUGIN_BYTES) {
          const rel = path.relative(fullDir, abs)
          const text = await fs.readFile(abs, 'utf8')
          documents.set(rel.split(path.sep).join('/'), text)
          if (needsPolicyReview(rel) || checkPluginText(text)) {
            errors.push(`${POLICY_HOLD} in ${relativeDir}/${rel} (requires content review)`)
          }
        }
      } else {
        errors.push(`hosted-plugin "${relativeDir}" contains unsupported file type: ${path.relative(fullDir, abs)}`)
      }
    }
  }
  await walk(fullDir)
  if (isPlainObject(manifest) && typeof manifest.name === 'string') {
    const quality = assessQuality(manifest, documents)
    if (quality.reason) errors.push(relativeDir + ': ' + quality.reason)
    if (!quality.qualityDigest && !quality.reason && !manifest.contributes) errors.push(relativeDir + ': quality:no-content')
  }
  if (totalFiles > MAX_HOSTED_PLUGIN_FILES) {
    errors.push(`hosted-plugin "${relativeDir}" exceeds file count limit (${totalFiles} > ${MAX_HOSTED_PLUGIN_FILES})`)
  }
  if (totalBytes > MAX_HOSTED_PLUGIN_BYTES) {
    errors.push(`hosted-plugin "${relativeDir}" exceeds size limit (${totalBytes} > ${MAX_HOSTED_PLUGIN_BYTES} bytes)`)
  }
}

export async function validateCatalogEntry(entry, { expectedFileId, repoRoot }) {
  const errors = []
  if (!isPlainObject(entry)) {
    return ['Entry root must be a JSON object']
  }
  if (needsPolicyReview(entry)) errors.push(`${POLICY_HOLD} in catalog metadata (requires content review)`)
  if (entry.qualityDigest !== undefined && (entry.source?.kind !== 'github'
    || typeof entry.qualityDigest !== 'string' || !SHA256_RE.test(entry.qualityDigest))) {
    errors.push('qualityDigest must be a SHA-256 content fingerprint for a GitHub source')
  }
  if (entry.githubIdentity !== undefined && (entry.source?.kind !== 'github'
    || typeof entry.githubIdentity !== 'string' || !SHA256_RE.test(entry.githubIdentity))) {
    errors.push('githubIdentity must be a SHA-256 identity fingerprint for a GitHub source')
  }

  for (const key of Object.keys(entry)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      errors.push(`Unknown top-level property: "${key}"`)
    }
  }

  if (entry.schemaVersion !== 1) {
    errors.push('schemaVersion must be 1')
  }
  if (typeof entry.id !== 'string' || !ENTRY_ID_RE.test(entry.id)) {
    errors.push(`id must match ${ENTRY_ID_RE}: got "${String(entry.id)}"`)
  } else if (expectedFileId && entry.id !== expectedFileId) {
    errors.push(`id "${entry.id}" must match filename "${expectedFileId}.json"`)
  }

  if (entry.order !== undefined && (!Number.isInteger(entry.order) || entry.order < 1)) {
    errors.push('order must be a positive integer')
  }
  if (!isNonEmptyString(entry.name, 120)) errors.push('name must be a non-empty string (<= 120 chars)')
  if (!isNonEmptyString(entry.summary, 400)) errors.push('summary must be a non-empty string (<= 400 chars)')
  if (!isNonEmptyString(entry.description, 2000)) errors.push('description must be a non-empty string (<= 2000 chars)')
  if (!ALLOWED_CATEGORIES.has(entry.category)) {
    errors.push(`category must be one of ${[...ALLOWED_CATEGORIES].join(', ')}`)
  }
  if (entry.featured !== undefined && typeof entry.featured !== 'boolean') {
    errors.push('featured must be a boolean')
  }

  if (!Array.isArray(entry.capabilities) || entry.capabilities.length === 0) {
    errors.push('capabilities must be a non-empty array')
  } else {
    const seen = new Set()
    for (const cap of entry.capabilities) {
      if (!ALLOWED_CAPABILITIES.has(cap)) {
        errors.push(`Unsupported capability tag: "${String(cap)}"`)
      } else if (seen.has(cap)) {
        errors.push(`Duplicate capability tag: "${cap}"`)
      }
      seen.add(cap)
    }
  }

  if (!ALLOWED_AUTH_MODES.has(entry.authMode)) {
    errors.push(`authMode must be one of ${[...ALLOWED_AUTH_MODES].join(', ')}`)
  }
  if (!isNonEmptyString(entry.authBadge, 80)) errors.push('authBadge must be a non-empty string')
  if (entry.prerequisiteNote !== undefined && !isNonEmptyString(entry.prerequisiteNote, 1000)) {
    errors.push('prerequisiteNote must be a non-empty string (<= 1000 chars)')
  }

  if (entry.credentialSetup !== undefined) {
    if (!isPlainObject(entry.credentialSetup)) {
      errors.push('credentialSetup must be an object')
    } else {
      if (!isNonEmptyString(entry.credentialSetup.label, 120)) errors.push('credentialSetup.label must be non-empty')
      validatePublicHttpsUrl(entry.credentialSetup.url, 'credentialSetup.url', errors)
      if (entry.credentialSetup.hint !== undefined && !isNonEmptyString(entry.credentialSetup.hint, 600)) {
        errors.push('credentialSetup.hint must be a non-empty string')
      }
    }
  }

  if (entry.examplePrompts !== undefined) {
    if (!Array.isArray(entry.examplePrompts) || entry.examplePrompts.length === 0 || entry.examplePrompts.length > 10) {
      errors.push('examplePrompts must be an array with 1..10 items')
    } else {
      entry.examplePrompts.forEach((prompt, idx) => {
        if (!isNonEmptyString(prompt, 400)) errors.push(`examplePrompts[${idx}] must be a non-empty string`)
      })
    }
  }

  if (entry.includedItems !== undefined) {
    if (!Array.isArray(entry.includedItems) || entry.includedItems.length === 0 || entry.includedItems.length > 20) {
      errors.push('includedItems must be an array with 1..20 items')
    } else {
      entry.includedItems.forEach((item, idx) => {
        if (!isPlainObject(item) || !isNonEmptyString(item.label, 120) || !isNonEmptyString(item.detail, 600)) {
          errors.push(`includedItems[${idx}] must have non-empty label and detail`)
        }
      })
    }
  }

  if (entry.highlightedTools !== undefined) {
    if (!Array.isArray(entry.highlightedTools) || entry.highlightedTools.length === 0 || entry.highlightedTools.length > 20) {
      errors.push('highlightedTools must be an array with 1..20 items')
    } else {
      entry.highlightedTools.forEach((tool, idx) => {
        if (!isPlainObject(tool) || !isNonEmptyString(tool.name, 160) || !isNonEmptyString(tool.summary, 600)) {
          errors.push(`highlightedTools[${idx}] must have non-empty name and summary`)
        }
        if (tool?.example !== undefined && !isNonEmptyString(tool.example, 800)) {
          errors.push(`highlightedTools[${idx}].example must be a non-empty string`)
        }
      })
    }
  }

  if (!isNonEmptyString(entry.author, 120)) errors.push('author must be a non-empty string')
  if (entry.previewUrl !== undefined) validatePublicHttpsUrl(entry.previewUrl, 'previewUrl', errors)
  validatePublicHttpsUrl(entry.homepageUrl, 'homepageUrl', errors)
  validatePublicHttpsUrl(entry.repositoryUrl, 'repositoryUrl', errors)

  if (!isPlainObject(entry.source)) {
    errors.push('source must be an object')
  } else {
    const src = entry.source
    if (src.kind === 'github') {
      if (typeof src.repository !== 'string' || !GITHUB_REPO_RE.test(src.repository)) {
        errors.push(`source.repository must match owner/repo: got "${String(src.repository)}"`)
      }
      if (src.ref !== undefined && !isNonEmptyString(src.ref, 120)) errors.push('source.ref must be non-empty')
      if (src.subdirectory !== undefined) validateSafeRelativeSubdir(src.subdirectory, 'source.subdirectory', errors)
      if (src.plugin !== undefined && !isNonEmptyString(src.plugin, 120)) errors.push('source.plugin must be non-empty')
    } else if (src.kind === 'zip') {
      validatePublicHttpsUrl(src.url, 'source.url', errors)
      if (src.sha256 !== undefined && (typeof src.sha256 !== 'string' || !SHA256_RE.test(src.sha256))) {
        errors.push('source.sha256 must be a 64-char lowercase hex SHA-256')
      }
      if (src.subdirectory !== undefined) validateSafeRelativeSubdir(src.subdirectory, 'source.subdirectory', errors)
      if (src.plugin !== undefined && !isNonEmptyString(src.plugin, 120)) errors.push('source.plugin must be non-empty')
    } else if (src.kind === 'hosted-plugin') {
      if (typeof src.directory !== 'string' || !HOSTED_DIR_RE.test(src.directory)) {
        errors.push(`source.directory must match plugins/<slug>: got "${String(src.directory)}"`)
      } else if (repoRoot) {
        await inspectHostedPluginDirectory(repoRoot, src.directory, errors)
      }
    } else if (src.kind === 'mcp-http') {
      validateMcpHttpDeclaration(src, 'source', errors)
    } else if (src.kind === 'mcp-stdio') {
      if (!isNonEmptyString(src.serverKey, 80)) errors.push('source.serverKey must be non-empty')
      if (!isNonEmptyString(src.name, 120)) errors.push('source.name must be non-empty')
      if (!ALLOWED_STDIO_COMMANDS.has(src.command)) {
        errors.push(`source.command must be one of ${[...ALLOWED_STDIO_COMMANDS].join(', ')}`)
      }
      if (!Array.isArray(src.args) || src.args.length === 0) {
        errors.push('source.args must be a non-empty array of strings')
      } else {
        src.args.forEach((arg, idx) => {
          if (!isNonEmptyString(arg, 240)) errors.push(`source.args[${idx}] must be a non-empty string`)
        })
      }
      if (src.env !== undefined) {
        if (!isPlainObject(src.env)) {
          errors.push('source.env must be a string dictionary')
        } else {
          for (const [k, v] of Object.entries(src.env)) {
            if (!isNonEmptyString(k, 80) || typeof v !== 'string') {
              errors.push(`source.env.${k} must have a string value`)
            }
          }
        }
      }
    } else {
      errors.push(`Unsupported source.kind: "${String(src.kind)}"`)
    }
  }

  if (entry.pluginName !== undefined && !isNonEmptyString(entry.pluginName, 120)) {
    errors.push('pluginName must be a non-empty string')
  }

  if (!Array.isArray(entry.packageIds) || entry.packageIds.length === 0) {
    errors.push('packageIds must be a non-empty array')
  } else {
    const seenPkg = new Set()
    for (const pkgId of entry.packageIds) {
      if (!isNonEmptyString(pkgId, 120)) errors.push('packageIds items must be non-empty strings')
      else if (seenPkg.has(pkgId)) errors.push(`Duplicate packageId: "${pkgId}"`)
      else seenPkg.add(pkgId)
    }
  }

  if (entry.mcpOverrides !== undefined) {
    if (!Array.isArray(entry.mcpOverrides)) {
      errors.push('mcpOverrides must be an array')
    } else {
      entry.mcpOverrides.forEach((override, idx) => {
        if (!isPlainObject(override)) {
          errors.push(`mcpOverrides[${idx}] must be an object`)
          return
        }
        if (override.serverKey !== undefined && !isNonEmptyString(override.serverKey, 80)) {
          errors.push(`mcpOverrides[${idx}].serverKey must be non-empty`)
        }
        validatePublicHttpsUrl(override.url, `mcpOverrides[${idx}].url`, errors)
      })
    }
  }

  if (entry.companionMcp !== undefined) {
    if (!Array.isArray(entry.companionMcp)) {
      errors.push('companionMcp must be an array')
    } else {
      entry.companionMcp.forEach((mcp, idx) => validateMcpHttpDeclaration(mcp, `companionMcp[${idx}]`, errors))
    }
  }

  if (!entry.iconGlyph && !entry.iconUrl) {
    errors.push('At least one of iconGlyph or iconUrl must be provided')
  }
  if (entry.iconGlyph !== undefined && !isNonEmptyString(entry.iconGlyph, 64)) {
    errors.push('iconGlyph must be a non-empty string')
  }
  if (entry.iconUrl !== undefined) {
    if (!isNonEmptyString(entry.iconUrl, 300)) {
      errors.push('iconUrl must be a non-empty string')
    } else if (entry.iconUrl.startsWith('https://')) {
      validatePublicHttpsUrl(entry.iconUrl, 'iconUrl', errors)
    } else if (entry.iconUrl.startsWith('icons/')) {
      validateSafeRelativeSubdir(entry.iconUrl, 'iconUrl', errors)
      const ext = path.posix.extname(entry.iconUrl).toLowerCase()
      if (!ALLOWED_ICON_EXTENSIONS.has(ext)) {
        errors.push(`iconUrl extension "${ext}" is not allowed`)
      } else if (repoRoot) {
        const iconPath = path.resolve(repoRoot, entry.iconUrl)
        try {
          const stat = await fs.lstat(iconPath)
          if (!stat.isFile() || stat.isSymbolicLink()) {
            errors.push(`iconUrl must reference a regular file: ${entry.iconUrl}`)
          }
        } catch {
          errors.push(`iconUrl file does not exist: ${entry.iconUrl}`)
        }
      }
    } else {
      errors.push('iconUrl must be either an "icons/<file>" repo path or an https:// URL')
    }
  }

  if (typeof entry.iconAccent !== 'string' || !HEX_COLOR_RE.test(entry.iconAccent)) {
    errors.push(`iconAccent must be a 6-digit hex color (e.g. #059669): got "${String(entry.iconAccent)}"`)
  }

  if (entry.i18n !== undefined) {
    if (!isPlainObject(entry.i18n)) {
      errors.push('i18n must be an object keyed by BCP-47 locale')
    } else {
      const allowedLocaleFields = new Set([
        'name',
        'summary',
        'description',
        'authBadge',
        'prerequisiteNote',
        'credentialSetup',
        'examplePrompts',
        'includedItems',
        'highlightedTools',
      ])
      for (const [locale, bundle] of Object.entries(entry.i18n)) {
        if (!LOCALE_KEY_RE.test(locale)) {
          errors.push(`i18n locale key "${locale}" is not a valid BCP-47 tag`)
          continue
        }
        if (!isPlainObject(bundle)) {
          errors.push(`i18n["${locale}"] must be an object`)
          continue
        }
        for (const key of Object.keys(bundle)) {
          if (!allowedLocaleFields.has(key)) {
            errors.push(`i18n["${locale}"].${key} is not an allowed field`)
          }
        }
      }
    }
  }

  return errors
}

export async function loadAndValidateMarketplace(repoRoot) {
  const errors = []
  const shelvesPath = path.join(repoRoot, 'shelves.json')
  let shelvesData
  try {
    shelvesData = JSON.parse(await fs.readFile(shelvesPath, 'utf8'))
  } catch (error) {
    return { ok: false, errors: [`Failed to read shelves.json: ${error.message}`], shelves: [], entries: [] }
  }
  if (!isPlainObject(shelvesData) || shelvesData.schemaVersion !== 1 || !Array.isArray(shelvesData.shelves)) {
    errors.push('shelves.json must have schemaVersion: 1 and a shelves array')
  }

  const entriesDir = path.join(repoRoot, 'entries')
  let fileNames
  try {
    fileNames = (await fs.readdir(entriesDir)).filter(name => name.endsWith('.json')).sort((a, b) => a.localeCompare(b, 'en'))
  } catch (error) {
    return { ok: false, errors: [...errors, `Failed to read entries directory: ${error.message}`], shelves: [], entries: [] }
  }

  if (fileNames.length === 0) {
    errors.push('entries/ directory contains no .json catalog entries')
  }

  const seenIds = new Set()
  const entries = []

  for (const fileName of fileNames) {
    const expectedFileId = fileName.slice(0, -'.json'.length)
    const fullPath = path.join(entriesDir, fileName)
    let parsed
    try {
      parsed = JSON.parse(await fs.readFile(fullPath, 'utf8'))
    } catch (error) {
      errors.push(`entries/${fileName}: invalid JSON (${error.message})`)
      continue
    }

    const entryErrors = await validateCatalogEntry(parsed, { expectedFileId, repoRoot })
    for (const err of entryErrors) {
      errors.push(`entries/${fileName}: ${err}`)
    }
    if (entryErrors.length === 0) {
      if (seenIds.has(parsed.id)) {
        errors.push(`Duplicate entry id: "${parsed.id}"`)
      } else {
        seenIds.add(parsed.id)
        entries.push(parsed)
      }
    }
  }

  entries.sort((left, right) => {
    const leftOrder = left.order ?? Number.MAX_SAFE_INTEGER
    const rightOrder = right.order ?? Number.MAX_SAFE_INTEGER
    if (leftOrder !== rightOrder) return leftOrder - rightOrder
    return left.id.localeCompare(right.id, 'en')
  })

  return {
    ok: errors.length === 0,
    errors,
    shelves: Array.isArray(shelvesData?.shelves) ? shelvesData.shelves : [],
    entries,
  }
}
