<div align="center">
  <h1>HongBaoShu Plugin Marketplace</h1>
  <p>Official directory of open-source plugins, skills, MCP servers, themes, and extensions for <a href="https://github.com/MaoWuStudio/HBS">HBS (鸿宝书)</a>.</p>
  <p>
    <a href="LICENSE"><img alt="License: MPL-2.0" src="https://img.shields.io/badge/license-MPL--2.0-B0542F?style=flat-square"></a>
    <a href="schema/catalog-entry.v1.schema.json"><img alt="Standard: Agent Plugins 1.0" src="https://img.shields.io/badge/format-Agent%20Plugins%201.0-211F1C?style=flat-square"></a>
    <a href="https://discord.gg/bfBDuAcdR"><img alt="Discord" src="https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square"></a>
  </p>
  <p>
    <a href="README.md">简体中文</a> ·
    <b>English</b> ·
    <a href="https://github.com/MaoWuStudio/HBS">HBS Repository</a> ·
    <a href="CONTRIBUTING.md">Contributing</a> ·
    <a href="https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new/choose">Recommend / Report</a> ·
    <a href="docs/governance.md">Governance</a>
  </p>
</div>

[![HBS Plugin Marketplace](.github/assets/marketplace-preview.png)](https://maowu.studio/hongbaoshu.html#plugins)

---

### Install in HBS

Open **Plugins → Marketplace** inside HBS to browse and install with one click—no GitHub token required. Installing copies package files only and never runs post-install scripts.

### Submit a Plugin

The catalog indexes external GitHub plugin repos (`github`), remote or local MCP servers (`mcp-http` / `mcp-stdio`), in-repo hosted plugins (`hosted-plugin` for skills, themes, language packs, and workbench apps), and curated open-source Chromium extensions.

Minimal hosted plugin layout (see [`templates/hosted-plugin-template`](templates/hosted-plugin-template)):

```text
my-plugin/
├── plugin.json               # Manifest (name, version, and contributed capabilities)
├── icon.svg                  # Optional icon
└── skills/my-skill/SKILL.md  # Skills, MCP configs, apps, themes, or language packs
```

Two ways to publish (details in **[CONTRIBUTING.md](CONTRIBUTING.md)**):

1. **Pull Request** — Add `entries/<id>.json` pinned to an immutable 40-char Git commit SHA, SHA-256 digest, or exact package version, verify with `npm run check`, and open a PR.
2. **Topic Discovery** — Add the `hbs-plugin` topic to your public GitHub repository for automated candidate discovery.

### Local Validation & Preview

All tooling uses only the Node.js `>= 22` standard library (zero external npm dependencies):

```bash
npm run check     # Validate schemas & security rules, run tests, and build catalog
npm run preview   # Preview cards and /catalog.v1.json at http://127.0.0.1:4178
```

> [!IMPORTANT]
> Make sure you trust a third-party plugin or remote MCP server before installing. Every entry is pinned to an immutable revision, and all moderation/revocation records are published transparently in [`moderation/revocations.v1.json`](moderation/revocations.v1.json). See **[Governance & Operations](docs/governance.md)** for full discovery, ranking, and moderation specs.

### License & Support

Marketplace tooling is licensed under [MPL-2.0](LICENSE); individual listed plugins retain their respective licenses. Report policy issues via [Issues](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new/choose), and report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/security/advisories/new) or `security@maowu.studio`.

Maintained by Maowu Studio ([NovEt](https://github.com/NovEt-Chan), [Xu Ye](https://github.com/StarSkyChiba638)) · [maowu.studio](https://maowu.studio) · [Patreon](https://www.patreon.com/cw/maowustudio) · [Afdian](https://afdian.com/a/maowustudio)
