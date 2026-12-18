// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { deflateRawSync } from 'node:zlib'

const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '__MACOSX'])
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/iu

const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  CRC32_TABLE[i] = c >>> 0
}

export function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function collectFiles(rootDir, currentRel = '') {
  const targetDir = currentRel ? path.join(rootDir, currentRel) : rootDir
  const entries = await fs.readdir(targetDir, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const files = []
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) continue
    if (WINDOWS_RESERVED_RE.test(entry.name) || /[.\s]$/u.test(entry.name)) {
      throw new Error(`Unsupported file name in plugin package: ${entry.name}`)
    }
    const fullPath = path.join(targetDir, entry.name)
    const stats = await fs.lstat(fullPath)
    if (stats.isSymbolicLink()) {
      throw new Error(`Symbolic links are forbidden in hosted plugins: ${path.posix.join(currentRel, entry.name)}`)
    }
    const relPosix = currentRel ? `${currentRel}/${entry.name}` : entry.name
    if (stats.isDirectory()) {
      files.push(...await collectFiles(rootDir, relPosix))
    } else if (stats.isFile()) {
      files.push({ relPath: relPosix, fullPath, size: stats.size })
    } else {
      throw new Error(`Unsupported special file in hosted plugin: ${relPosix}`)
    }
  }
  return files
}

/**
 * Creates a deterministic PKZIP archive compatible with HBS package-source.ts:
 * - POSIX paths, UTF-8 flag set, regular file mode (0100644), no symlinks
 * - Fixed DOS timestamp (2026-01-01 00:00:00) for bit-for-bit reproducible SHA-256
 */
export async function createDeterministicZipFromDirectory(sourceDir) {
  const files = await collectFiles(sourceDir)
  if (files.length === 0) {
    throw new Error(`Cannot package empty plugin directory: ${sourceDir}`)
  }

  const dosTime = 0x0000
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1
  const utf8Flag = 0x0800
  const unixRegularFileAttr = (0o100644 << 16) >>> 0

  const localParts = []
  const centralParts = []
  let offset = 0

  for (const file of files) {
    const raw = await fs.readFile(file.fullPath)
    const nameBytes = Buffer.from(file.relPath, 'utf8')
    const checksum = crc32(raw)
    const deflated = deflateRawSync(raw, { level: 9 })
    const useDeflate = deflated.length < raw.length
    const payload = useDeflate ? deflated : raw
    const method = useDeflate ? 8 : 0

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(utf8Flag, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(payload.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBytes.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBytes, payload)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE((3 << 8) | 20, 4) // creator OS = Unix (3), version 2.0
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(utf8Flag, 8)
    centralHeader.writeUInt16LE(method, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(payload.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBytes.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(unixRegularFileAttr, 38)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBytes)
    offset += localHeader.length + nameBytes.length + payload.length
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  const buffer = Buffer.concat([...localParts, ...centralParts, eocd])
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  return { buffer, sha256, fileCount: files.length }
}
