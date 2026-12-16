# 投稿插件指南 / Contributing to HongBaoShu Plugin Marketplace

欢迎向鸿宝书（HBS）插件市场提交官方或开源插件！所有上架和更新均通过 **GitHub Pull Request** 完成，CI 会自动进行 Schema 与安全校验。

## 方式一：提交外部指针条目（推荐，适用于官方 GitHub 插件或远程/本地 MCP）

1. 在 `entries/` 下新建 `entries/<your-plugin-id>.json`（ID 必须为小写字母、数字和连字符，且与文件名严格一致）。
2. 参考 `schema/catalog-entry.v1.schema.json` 或现有条目（如 `entries/context7.json`、`entries/deepwiki.json`）填写元数据。
3. 如需自定义图标，将干净的 SVG/PNG 放入 `icons/<your-plugin-id>.svg` 并在条目中填写 `"iconUrl": "icons/<your-plugin-id>.svg"`。
4. 推荐在 `i18n` 中同时提供 `en-US` / `zh-CN` 文案，HBS 客户端将按用户界面语言自动展示，无需等待客户端发版。

## 方式二：提交仓内托管插件（适用于轻量技能、主题、语言包或交互页面）

1. 复制 `templates/hosted-plugin-template/` 到 `plugins/<your-plugin-slug>/` 并修改 `plugin.json` 与技能/页面资源。
2. 在 `entries/<your-plugin-slug>.json` 中将 `source` 设为：
   ```json
   "source": {
     "kind": "hosted-plugin",
     "directory": "plugins/<your-plugin-slug>"
   }
   ```
3. 合并到 `main` 时，GitHub Actions 会自动把该目录打成确定性 ZIP（无符号链接、UTF-8 路径、SHA-256 校验），并在最终发布的 `catalog.v1.json` 中重写为标准可下载的 `zip` 源。

## 外观扩展与精选浏览器扩展

HBS 皮肤可使用 `appearance-themes` 分类和 `主题`、`皮肤` 标签。可选的 `previewUrl` 是供用户主动打开的 HTTPS 截图链接。其他新增分类包括 `workbench-apps`、`prompts-personas` 和 `channels-automation`。

浏览器扩展在 `browser-extensions.v1.json` 单独投稿。参考其中的 Dark Reader 条目，填写稳定的 `id`、名称、中英文简介、分类、作者、许可证和 `source`。仅收录由开源项目官方 GitHub Releases 提供的 Chromium 安装包。审核时核对许可证、商店 ID 和最新正式发布包，确认 `assetPattern` 唯一匹配已构建 ZIP。可用一个 `*` 匹配版本号。请勿使用源码压缩包或下载镜像。更新时保持相同的条目 ID 和作者仓库。

从官方 Chromium 发布包的 `manifest.json` 中找到 `icons` 指向的 PNG，原样保存到 `icons/browser/<条目 id>.png`。优先选择 48 或 64 像素的图标，保留原作者署名及许可证信息。构建时市场会把图标嵌入 `dist/browser-extensions.v1.json`，客户端离线目录也使用这份构建结果。

## 安全红线（CI 会自动拦截）

- 禁止非 `https://` 的远程 URL，禁止在 URL 中嵌入用户名/密码，禁止指向 `localhost` 或私网地址。
- 禁止在 `subdirectory` 或仓内插件中包含 `..` 路径穿越或符号链接（symlink）。
- 仓内托管插件禁止打包 `node_modules/`、`.git/` 或超大二进制文件（单包上限 20 MiB / 500 文件）。
- `mcp-stdio` 仅允许标准受控启动器（`npx`、`uvx`、`node`、`python`、`python3`）。

## 提交前本地验证

```bash
npm run check
```

确保校验、单测和构建全部通过后提交 PR。
