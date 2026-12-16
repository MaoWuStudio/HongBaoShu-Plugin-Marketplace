# HongBaoShu Plugin Marketplace · 鸿宝书官方插件市场

无服务器（Serverless）、纯 GitHub 驱动的 [鸿宝书（HongBaoShu / HBS）](https://github.com/MaoWuStudio/HongBaoShu) 官方插件市场仓库。

- **零服务器成本**：所有插件条目以单文件 JSON 存于 `entries/`，PR 合并到 `main` 后由 GitHub Actions 自动校验、打包并发布静态 `catalog.v1.json` 和 `browser-extensions.v1.json` 到 `catalog-dist` 分支。
- **双轨托管**：
  - **指针型条目**：指向第三方官方 GitHub 插件仓库（`github`）、标准远程 MCP（`mcp-http`）、标准本地 MCP（`mcp-stdio`）或带 SHA-256 校验的 ZIP（`zip`）；
  - **仓内托管型**：轻量技能、主题、语言包或页面插件可直接放进 `plugins/<slug>/`，构建时自动打成确定性 ZIP 并生成 SHA-256。
- **零外部 npm 依赖**：所有校验、确定性 ZIP 打包、构建和预览脚本均仅使用 Node.js >= 22 标准库，CI 秒级运行、无供应链包袱。

## 目录结构

```text
HongBaoShu-Plugin-Marketplace/
├── browser-extensions.v1.json         # 精选浏览器扩展与上游发布包匹配规则
├── shelves.json                       # 市场货架与多语言标题
├── schema/                            # JSON Schema (v1)
│   ├── catalog-entry.v1.schema.json
│   └── catalog.v1.schema.json
├── entries/                           # 每个插件一个独立 JSON（entries/<id>.json）
├── plugins/                           # 仓内托管插件源码（plugins/<slug>/plugin.json）
├── icons/                             # 外置 SVG/PNG 插件图标（可选）
├── templates/hosted-plugin-template/  # 仓内插件投稿模板
├── scripts/
│   ├── validate.mjs                   # 全量条目、安全策略与仓内插件校验
│   ├── build-catalog.mjs              # 生成 dist/catalog.v1.json、sha256、ZIP 与静态网页
│   ├── preview-server.mjs             # 本地预览与 HBS 私有测试用静态服务（支持 ETag/304）
│   └── import-from-hbs.mjs            # 从 HBS 客户端导出初始种子条目的维护脚本
├── test/marketplace.test.mjs          # Node 内置自动化测试
└── .github/workflows/
    ├── pr-check.yml                   # PR 自动质检
    └── publish-catalog.yml            # 合并 main 自动构建并发布到 catalog-dist 分支
```

## 本地命令

```bash
npm run validate   # 校验 shelves.json、全部 entries/*.json 与仓内插件
npm run test       # 运行单元测试（含确定性 ZIP 打包与 ETag/304 测试）
npm run build      # 生成 dist/ 静态目录、SHA-256 摘要、ZIP 与 index.html
npm run check      # 依次执行 validate + test + build
npm run preview    # 启动本地预览服务 http://127.0.0.1:4178（含 /catalog.v1.json）
```

## 私有测试阶段 vs 正式公开发布

### 当前（Private 私有测试阶段）
1. GitHub Actions 每次推送 `main` 都会自动校验、测试并把构建好的静态目录推送到孤立分支 **`catalog-dist`**（同时保留 30 天 Workflow Artifact），无需开启公开 GitHub Pages 即可完整验证整条发布链路。
2. 与本地 HBS 客户端联调时，推荐直接运行：
   ```bash
   npm run preview
   ```
   即可在 `http://127.0.0.1:4178/catalog.v1.json` 预览最新静态目录（支持 `ETag` 与 `304 Not Modified`），同时在浏览器打开 `http://127.0.0.1:4178/` 可视化检查所有卡片与中英双语切换。
3. 也可通过带 `GITHUB_TOKEN` 的 GitHub Raw / API 直接读取私有仓 `catalog-dist` 分支的 `catalog.v1.json`。

### 正式公开

正式仓库名为 `MaoWuStudio/HongBaoShu-Plugin-Marketplace`。客户端默认读取 `catalog-dist` 分支的 [HBS 市场](https://raw.githubusercontent.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/catalog-dist/catalog.v1.json) 与 [浏览器扩展](https://raw.githubusercontent.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/catalog-dist/browser-extensions.v1.json)。公开仓库后即可读取，静态预览页可按需启用 GitHub Pages。

`MARKETPLACE_BASE_URL` 控制构建产物中的托管 ZIP 和图标地址。客户端使用 `HBS_MARKETPLACE_GITHUB_REPO` 选择仓库，或用 `HBS_MARKETPLACE_CATALOG_URL` 和 `HBS_BROWSER_EXTENSION_CATALOG_URL` 分别覆盖目录的 HTTPS 直链。

## 贡献插件

详见 [CONTRIBUTING.md](CONTRIBUTING.md)。本仓库采用 [MPL-2.0](LICENSE) 开源许可。
