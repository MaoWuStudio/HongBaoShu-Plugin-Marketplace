// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readBrowserCatalog } from './lib/browser-catalog.mjs'
import { loadModeration, restrictCatalog, targetOf } from './lib/moderation.mjs'
import { rankHot } from './lib/hot.mjs'
import { requireReleasePins } from './lib/release-pins.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAndValidateMarketplace } from './lib/schema.mjs'
import { createDeterministicZipFromDirectory } from './lib/zip.mjs'

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const out = { root: defaultRoot, outDir: null, baseUrl: process.env.MARKETPLACE_BASE_URL?.trim() || null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) out.root = path.resolve(argv[++i])
    else if (argv[i] === '--out' && argv[i + 1]) out.outDir = path.resolve(argv[++i])
    else if (argv[i] === '--metrics' && argv[i + 1]) out.metricsFile = path.resolve(argv[++i])
    else if (argv[i] === '--release') out.release = true
    else if (argv[i] === '--base-url' && argv[i + 1]) out.baseUrl = argv[++i].trim()
  }
  out.outDir ??= path.join(out.root, 'dist')
  if (out.baseUrl) out.baseUrl = out.baseUrl.replace(/\/+$/u, '')
  return out
}

function resolveGitCommit(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null
  } catch {
    return null
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function buildStaticHtmlPage(catalog, catalogSha256, hot) {
  const payload = JSON.stringify({
    marketplaceId: catalog.marketplaceId,
    generatedAt: catalog.generatedAt,
    sourceCommit: catalog.sourceCommit,
    catalogSha256,
    hot,
    shelves: catalog.shelves,
    entries: catalog.entries,
  }).replaceAll('<', '\\u003c')

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HongBaoShu Plugin Marketplace · 鸿宝书插件市场</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #faf9f6;
      --surface: #ffffff;
      --border: #e5e2dc;
      --text: #1c1917;
      --muted: #6b6660;
      --accent: #c2410c;
      --chip-bg: #f3f0ea;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #141312;
        --surface: #1e1c1a;
        --border: #2f2c28;
        --text: #f5f3ef;
        --muted: #a6a098;
        --accent: #ea580c;
        --chip-bg: #2a2724;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 32px 20px 64px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; border-bottom: 1px solid var(--border); padding-bottom: 20px; margin-bottom: 20px; }
    h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }
    .sub { margin: 6px 0 0; color: var(--muted); }
    .meta { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .btn { appearance: none; border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: 8px; padding: 7px 12px; font: inherit; cursor: pointer; text-decoration: none; }
    .btn:hover { border-color: var(--accent); }
    .toolbar { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 20px; align-items: center; }
    .search { flex: 1 1 260px; padding: 9px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; }
    .shelves { display: flex; flex-wrap: wrap; gap: 6px; }
    .shelf { padding: 6px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; font-size: 13px; }
    .shelf.active { background: var(--accent); border-color: var(--accent); color: #fff; }
    #ranking-info { margin: 0 0 16px; font-size: 13px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; display: flex; flex-direction: column; gap: 10px; }
    .card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .title-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .badge-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
    .card-title { font-weight: 600; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .author { font-size: 12px; color: var(--muted); }
    .summary { margin: 0; color: var(--muted); font-size: 13px; flex: 1; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--chip-bg); color: var(--text); }
    .card-foot { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--muted); border-top: 1px solid var(--border); padding-top: 10px; }
    .card-foot a { color: var(--accent); text-decoration: none; }
    footer { margin-top: 36px; font-size: 12px; color: var(--muted); text-align: center; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1 id="page-title">鸿宝书插件市场 · HongBaoShu Plugin Marketplace</h1>
        <p class="sub" id="page-sub">Serverless static plugin directory (${escapeHtml(String(catalog.entries.length))} entries · schema v${escapeHtml(String(catalog.schemaVersion))})</p>
      </div>
      <div class="meta">
        <button class="btn" id="lang-btn" type="button">EN / 中文</button>
        <a class="btn" href="./catalog.v1.json">catalog.v1.json</a>
        <a class="btn" href="./manifest.json">manifest.json</a>
      </div>
    </header>
    <div class="toolbar">
      <input class="search" id="search" type="search" placeholder="Search plugins / 搜索插件名称、能力或作者..." />
      <div class="shelves" id="shelves"></div>
    </div>
    <p class="sub" id="ranking-info" hidden></p>
    <main class="grid" id="grid"></main>
    <footer>
      SHA-256: <code>${escapeHtml(catalogSha256.slice(0, 16))}…</code> · Generated ${escapeHtml(catalog.generatedAt)}
    </footer>
  </div>
  <script>
    const DATA = ${payload};
    let lang = (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
    const ranks = new Map((DATA.hot?.entries || []).map((item, index) => [item.id, index + 1]));
    let activeShelf = location.hash === '#hot' && ranks.size ? 'hot' : 'all';
    let query = '';

    function esc(value) {
      return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    function loc(entry, field) {
      return (entry.i18n && entry.i18n[lang] && entry.i18n[lang][field]) || entry[field] || '';
    }

    function renderShelves() {
      const container = document.getElementById('shelves');
      const items = [{ id: 'all', title: '全部', titleEn: 'All' }, ...DATA.shelves];
      if (ranks.size) items.splice(1, 0, { id: 'hot', title: 'GitHub 热门', titleEn: 'GitHub Popular' });
      container.innerHTML = '';
      for (const shelf of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'shelf' + (activeShelf === shelf.id ? ' active' : '');
        btn.textContent = lang === 'zh-CN' ? shelf.title : shelf.titleEn;
        btn.onclick = () => { activeShelf = shelf.id; render(); };
        container.appendChild(btn);
      }
    }

    function render() {
      renderShelves();
      const hot = activeShelf === 'hot';
      const info = document.getElementById('ranking-info');
      info.hidden = !hot;
      if (hot) {
        const date = DATA.hot.observedAt.slice(0, 10);
        info.textContent = lang === 'zh-CN'
          ? date + ' · 按 GitHub 关注度、维护活跃度和使用说明完整度排序。同仓库插件轮流展示。'
          : date + ' · GitHub interest, recent activity and usage documentation. Plugins from one repository take turns.';
      }
      const q = query.trim().toLowerCase();
      const filtered = DATA.entries.filter(entry => {
        if (hot && !ranks.has(entry.id)) return false;
        if (activeShelf === 'featured' && !entry.featured) return false;
        if (!hot && activeShelf !== 'all' && activeShelf !== 'featured' && entry.category !== activeShelf) return false;
        if (!q) return true;
        const hay = [entry.id, entry.name, entry.author, loc(entry, 'summary'), ...(entry.capabilities || [])].join(' ').toLowerCase();
        return hay.includes(q);
      });
      if (hot) filtered.sort((a, b) => ranks.get(a.id) - ranks.get(b.id));
      const grid = document.getElementById('grid');
      grid.innerHTML = '';
      for (const entry of filtered) {
        const card = document.createElement('article');
        card.className = 'card';
        const caps = (entry.capabilities || []).map(c => '<span class="chip">' + esc(c) + '</span>').join('');
        const auth = '<span class="chip">' + esc(loc(entry, 'authBadge') || entry.authMode) + '</span>';
        card.innerHTML =
          '<div class="card-head">' +
            '<div class="title-row">' +
              '<span class="badge-dot" style="background:' + esc(entry.iconAccent) + '"></span>' +
              '<span class="card-title">' + (hot ? '#' + ranks.get(entry.id) + ' ' : '') + esc(entry.name) + '</span>' +
            '</div>' +
            '<span class="author">' + esc(entry.author) + '</span>' +
          '</div>' +
          '<p class="summary">' + esc(loc(entry, 'summary')) + '</p>' +
          '<div class="chips">' + caps + auth + '</div>' +
          '<div class="card-foot">' +
            '<span>' + esc(entry.source.kind) + ' · ' + esc(entry.id) + '</span>' +
            '<a href="' + esc(entry.repositoryUrl) + '" target="_blank" rel="noreferrer">Source ↗</a>' +
          '</div>';
        grid.appendChild(card);
      }
    }

    document.getElementById('search').addEventListener('input', e => { query = e.target.value; render(); });
    document.getElementById('lang-btn').addEventListener('click', () => { lang = lang === 'zh-CN' ? 'en-US' : 'zh-CN'; render(); });
    render();
  </script>
</body>
</html>
`
}

export async function buildMarketplaceCatalog({
  root = defaultRoot, outDir = path.join(root, 'dist'), baseUrl = null, metricsFile, release = false,
} = {}) {
  const validation = await loadAndValidateMarketplace(root)
  if (!validation.ok) {
    throw new Error(`Marketplace validation failed:\n${validation.errors.map(e => `  - ${e}`).join('\n')}`)
  }

  const moderation = await loadModeration(root)
  const entries = restrictCatalog(validation.entries, moderation)
  if (release) requireReleasePins(entries)
  const browserCatalog = await readBrowserCatalog(root)
  const hot = metricsFile && rankHot(entries, JSON.parse(await fs.readFile(metricsFile, 'utf8')))
  await fs.rm(outDir, { recursive: true, force: true })
  await fs.mkdir(outDir, { recursive: true })

  await fs.writeFile(path.join(outDir, 'browser-extensions.v1.json'), JSON.stringify(browserCatalog, null, 2) + '\n')
  // Copy hosted icons if any exist
  const iconsSourceDir = path.join(root, 'icons')
  try {
    const iconFiles = await fs.readdir(iconsSourceDir, { withFileTypes: true })
    const regularIcons = iconFiles.filter(item => item.isFile() && item.name !== '.gitkeep')
    if (regularIcons.length > 0) {
      await fs.mkdir(path.join(outDir, 'icons'), { recursive: true })
      for (const icon of regularIcons) {
        await fs.copyFile(path.join(iconsSourceDir, icon.name), path.join(outDir, 'icons', icon.name))
      }
    }
  } catch {
    // icons/ is optional
  }

  const compiledEntries = []
  const packagedHostedPlugins = []

  for (const entry of entries) {
    const compiled = structuredClone(entry)
    delete compiled.schemaVersion
    delete compiled.order
    delete compiled.githubIdentity
    delete compiled.qualityDigest

    if (compiled.iconUrl && compiled.iconUrl.startsWith('icons/') && baseUrl) {
      compiled.iconUrl = `${baseUrl}/${compiled.iconUrl}`
    }

    if (compiled.source.kind === 'hosted-plugin') {
      const pluginDir = path.resolve(root, compiled.source.directory)
      const zipArtifact = await createDeterministicZipFromDirectory(pluginDir)
      const packagesDir = path.join(outDir, 'packages')
      await fs.mkdir(packagesDir, { recursive: true })
      const zipRelPath = `packages/${compiled.id}.zip`
      await fs.writeFile(path.join(outDir, zipRelPath), zipArtifact.buffer)

      compiled.source = {
        kind: 'zip',
        url: baseUrl ? `${baseUrl}/${zipRelPath}` : `./${zipRelPath}`,
        sha256: zipArtifact.sha256,
      }
      packagedHostedPlugins.push({
        id: compiled.id,
        directory: entry.source.directory,
        artifact: zipRelPath,
        sha256: zipArtifact.sha256,
        bytes: zipArtifact.buffer.length,
        fileCount: zipArtifact.fileCount,
      })
    }

    const hold = moderation.rules.find(rule => rule.id === compiled.id && rule.action === 'HOLD')
    if (hold && targetOf(compiled) !== hold.target) throw new Error('Update on hold: ' + compiled.id)
    compiledEntries.push(compiled)
  }

  if (release) requireReleasePins(compiledEntries)
  if (release && hot) {
    const positions = new Map(hot.entries.map((row, index) => [row.id, index + 1]))
    for (const entry of compiledEntries) if (positions.has(entry.id)) entry.hotRank = positions.get(entry.id)
  }
  const targets = Object.fromEntries(compiledEntries.map(entry => [entry.id, targetOf(entry)]))
  await fs.writeFile(path.join(outDir, 'moderation-targets.v1.json'), JSON.stringify(targets, null, 2) + '\n')
  await fs.writeFile(path.join(outDir, 'revocations.v1.json'), JSON.stringify(moderation, null, 2) + '\n')
  const generatedAt = new Date().toISOString()
  const sourceCommit = resolveGitCommit(root)

  const catalog = {
    schemaVersion: 1,
    marketplaceId: 'hongbaoshu-official',
    generatedAt,
    sourceCommit,
    baseUrl,
    shelves: validation.shelves,
    entries: compiledEntries,
  }

  const catalogJson = `${JSON.stringify(catalog, null, 2)}\n`
  const catalogSha256 = createHash('sha256').update(catalogJson, 'utf8').digest('hex')
  await fs.writeFile(path.join(outDir, 'catalog.v1.json'), catalogJson, 'utf8')
  await fs.writeFile(path.join(outDir, 'catalog.v1.sha256'), `${catalogSha256}  catalog.v1.json\n`, 'utf8')

  const manifest = {
    schemaVersion: 1,
    marketplaceId: catalog.marketplaceId,
    catalogFile: 'catalog.v1.json',
    sha256: catalogSha256,
    entryCount: compiledEntries.length,
    hostedPackageCount: packagedHostedPlugins.length,
    generatedAt,
    sourceCommit,
  }
  await fs.writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  // Emit an Agent Plugins ecosystem-compatible index for hosted plugins
  const agentsMarketplaceDir = path.join(outDir, '.agents', 'plugins')
  await fs.mkdir(agentsMarketplaceDir, { recursive: true })
  const ecoMarketplace = {
    name: 'hongbaoshu-official',
    metadata: {
      description: 'HongBaoShu (HBS) Official Plugin Marketplace',
      version: '1.0.0',
    },
    plugins: packagedHostedPlugins.map(item => ({
      name: item.id,
      source: {
        kind: 'zip',
        url: baseUrl ? `${baseUrl}/${item.artifact}` : `./${item.artifact}`,
        sha256: item.sha256,
      },
    })),
  }
  await fs.writeFile(
    path.join(agentsMarketplaceDir, 'marketplace.json'),
    `${JSON.stringify(ecoMarketplace, null, 2)}\n`,
    'utf8',
  )

  // Static landing page for GitHub Pages / local preview
  if (hot) await fs.writeFile(path.join(outDir, 'hot.v1.json'), JSON.stringify(hot, null, 2) + '\n')
  await fs.writeFile(path.join(outDir, 'index.html'), buildStaticHtmlPage(catalog, catalogSha256, hot), 'utf8')
  await fs.writeFile(path.join(outDir, '.nojekyll'), '', 'utf8')

  return { outDir, catalog, catalogSha256, manifest, packagedHostedPlugins }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2))
  buildMarketplaceCatalog(args)
    .then(result => {
      console.log(
        `Built marketplace catalog: ${result.catalog.entries.length} entries (${result.packagedHostedPlugins.length} hosted zips), sha256=${result.catalogSha256.slice(0, 12)} -> ${result.outDir}`,
      )
    })
    .catch(error => {
      console.error(error.message)
      process.exitCode = 1
    })
}
