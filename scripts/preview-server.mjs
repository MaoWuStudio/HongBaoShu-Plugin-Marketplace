// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMarketplaceCatalog } from './build-catalog.mjs'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const MIME_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.sha256': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
}

export async function startPreviewServer({
  root = defaultRoot,
  port = 4178,
  host = '127.0.0.1',
  outDir = path.join(root, '.tmp', 'preview-dist'),
} = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${host}`)
      let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/u, '')
      if (!relPath) relPath = 'index.html'
      const normalized = path.posix.normalize(relPath)
      if (normalized.startsWith('..') || normalized.includes('\0')) {
        res.writeHead(400).end('Bad request')
        return
      }
      const target = path.resolve(outDir, normalized)
      if (!target.startsWith(path.resolve(outDir) + path.sep) && target !== path.resolve(outDir)) {
        res.writeHead(403).end('Forbidden')
        return
      }
      let data
      try {
        data = await fs.readFile(target)
      } catch {
        res.writeHead(404).end('Not found')
        return
      }
      const etag = `"${createHash('sha256').update(data).digest('hex').slice(0, 32)}"`
      const headers = {
        'Content-Type': MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=60, must-revalidate',
        'Access-Control-Allow-Origin': '*',
        ETag: etag,
      }
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers).end()
        return
      }
      res.writeHead(200, headers).end(data)
    } catch (error) {
      res.writeHead(500).end(String(error))
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const baseUrl = `http://${host}:${actualPort}`

  await buildMarketplaceCatalog({ root, outDir, baseUrl })
  return {
    server,
    baseUrl,
    catalogUrl: `${baseUrl}/catalog.v1.json`,
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const portIdx = args.indexOf('--port')
  const port = portIdx >= 0 && args[portIdx + 1] ? Number(args[portIdx + 1]) : 4178
  startPreviewServer({ port })
    .then(({ baseUrl, catalogUrl }) => {
      console.log(`HBS Marketplace local preview running:`)
      console.log(`  Web UI:   ${baseUrl}/`)
      console.log(`  Catalog:  ${catalogUrl}`)
      console.log(`Press Ctrl+C to stop.`)
    })
    .catch(error => {
      console.error(error)
      process.exitCode = 1
    })
}
