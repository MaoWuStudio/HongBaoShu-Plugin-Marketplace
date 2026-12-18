<div align="center">
  <h1>鸿宝书官方插件市场</h1>
  <p>面向 <a href="https://github.com/MaoWuStudio/HBS">鸿宝书（HBS）</a> 的开源插件、技能、MCP 服务与扩展目录。</p>
  <p>
    <a href="LICENSE"><img alt="License: MPL-2.0" src="https://img.shields.io/badge/license-MPL--2.0-B0542F?style=flat-square"></a>
    <a href="schema/catalog-entry.v1.schema.json"><img alt="Standard: Agent Plugins 1.0" src="https://img.shields.io/badge/format-Agent%20Plugins%201.0-211F1C?style=flat-square"></a>
    <a href="https://discord.gg/bfBDuAcdR"><img alt="Discord" src="https://img.shields.io/badge/chat-Discord-5865F2?style=flat-square"></a>
  </p>
  <p>
    <b>简体中文</b> ·
    <a href="README.en.md">English</a> ·
    <a href="https://github.com/MaoWuStudio/HBS">鸿宝书主仓库</a> ·
    <a href="CONTRIBUTING.md">投稿指南</a> ·
    <a href="https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new/choose">推荐与举报</a> ·
    <a href="docs/governance.md">治理规范</a>
  </p>
</div>

[![鸿宝书插件市场](.github/assets/marketplace-preview.png)](https://maowu.studio/hongbaoshu.html#plugins)

---

### 安装插件

打开鸿宝书桌面端 → **插件 → HBS 市场** 即可搜索并一键安装，无需配置 GitHub 令牌。安装仅复制插件包文件，不会静默执行安装脚本。

### 提交你的插件

市场支持外部 GitHub 插件仓库（`github`）、本地或远程 MCP 服务（`mcp-stdio` / `mcp-http`）、仓内托管插件（`hosted-plugin`，含技能、主题、语言包与页面）以及精选开源 Chromium 浏览器扩展。

最简仓内插件结构（参见 [`templates/hosted-plugin-template`](templates/hosted-plugin-template)）：

```text
my-plugin/
├── plugin.json               # 插件清单（名称、版本与扩展声明）
├── icon.svg                  # 可选图标
└── skills/my-skill/SKILL.md  # 技能、MCP、页面、主题或语言包资源
```

两种投稿方式（详见 **[CONTRIBUTING.md](CONTRIBUTING.md)**）：

1. **Pull Request**：新增 `entries/<id>.json`（外部来源须固定 40 位 Git commit SHA、SHA-256 或精确包版本），本地运行 `npm run check` 通过后提交 PR。
2. **Topic 自动发现**：在公开 GitHub 插件仓库添加 `hbs-plugin` Topic，由市场定时扫描进入待审队列。

### 本地校验与预览

所有构建与校验脚本仅使用 Node.js `>= 22` 标准库（零外部 npm 依赖）：

```bash
npm run check     # 校验 Schema 与安全策略、运行单测并构建目录
npm run preview   # 在 http://127.0.0.1:4178 预览市场卡片与 /catalog.v1.json
```

> [!IMPORTANT]
> 请仅安装你信任的第三方插件与远程服务。所有收录条目均按不可变版本固定，透明下架与撤销记录公开于 [`moderation/revocations.v1.json`](moderation/revocations.v1.json)。完整候选发现、热门榜公式、绿色审核与紧急处置流程见 **[市场治理规范](docs/governance.md)**。

### 许可与支持

仓库构建框架采用 [MPL-2.0](LICENSE) 许可，收录的各插件保留其原始许可证。违规举报请提 [Issue](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new/choose)，未公开安全问题请走[私密上报](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/security/advisories/new)或 `security@maowu.studio`。

由 Maowu Studio（[NovEt](https://github.com/NovEt-Chan)、[许叶](https://github.com/StarSkyChiba638)）维护 · [maowu.studio](https://maowu.studio) · [爱发电](https://afdian.com/a/maowustudio) · [Patreon](https://www.patreon.com/cw/maowustudio)
