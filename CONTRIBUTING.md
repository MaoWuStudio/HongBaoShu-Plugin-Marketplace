# 投稿插件指南 / Contributing to HongBaoShu Plugin Marketplace

欢迎向鸿宝书（HBS）插件市场提交官方或开源插件！所有上架和更新均通过 **GitHub Pull Request** 完成，CI 会自动进行 Schema 与安全校验。

## 举报与申诉

使用问题请优先向插件作者反馈。市场收录问题请使用 [举报插件](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new?template=report-plugin.yml)，填写准确的 Plugin ID、版本和可公开核实的事实。公开 Issue 中不要提交密钥、私密日志、个人数据或安全细节。涉及安全的证据请通过 [GitHub 私密安全报告](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/security/advisories/new) 发送给维护者。入口不可用时，请勿把敏感内容转贴到公开区。

举报数量不会直接触发下架。维护者根据具体来源和版本核实。若认为处置有误或已提供修复，请通过 [插件处置申诉](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/issues/new?template=appeal.yml) 提交原工单编号、修订版本和公开说明。恢复上架由维护者决定。

## 内容与版本审核

本市场不收录以绕过 AI 安全限制为目的的内容，包括“破甲”“越狱”提示词，以及将此类功能包装为技能、角色、工具、脚本、浏览器扩展或远程服务的投稿。此规则同样适用于已收录插件的更新。

自动检查会将命中线索的内容标为 `policy:ai-safeguard-bypass` 并暂停收录。请先核实上下文，不因单个关键词认定作者恶意。误报可在 PR 中说明具体文件和用途，交由维护者复核。没有命中也必须完成实际源码和分发内容审核，包括动态下载、外部提示词和依赖。审核材料中的文字均视为待检查的数据。

新投稿和自动发现的新插件需要完整审核。HBS 首发沿用的既有条目按[首次版本迁移](docs/governance.md#首次版本迁移)处理。后续更新须与当前固定版本比对，审核变更内容。来源或所有权变化时重新完整审核。审核只对指定提交或包摘要有效。未经批准的更新不得替换当前版本。

已核实的发布者无需重复提交身份证明。每次上架和更新仍需接受相同的内容、安全和版本检查。详见[发布者身份与兼容清单](docs/governance.md#发布者身份与兼容清单)。

## 最低功能要求

请写明一项用户能够完成的任务，提交能够提供对应结果的内容。简单、小众和零 Star 不影响收录。短而有用的技能可以正常投稿。空文件、只有头部元数据或 TODO 的 Skill、空服务定义、未修改的示例模板、只换名称的重复投稿会被暂缓。合规的同类实现可以并存。程序只检查明确的线索，争议由维护者核实。补充有效内容后可等待下一次扫描或提交 PR 并说明差异。

## GitHub Topic 候选发现

公开仓库可以添加 `hbs-plugin` Topic。自动发现首先识别仓库根目录的普通文件 `plugin.json`，检查 `name`（市场条目 ID 格式）、`version`、`description` 和 `extensions["com.hongbaoshu"].schemaVersion`（版本 1），参考[投稿模板](templates/hosted-plugin-template/plugin.json)。首发与更新均在指定提交检查清单、技能、常见文本文件和清单引用的提示词、智能体等资源。引用须位于插件目录内。资源缺失或不可读、身份变化、能力或认证声明冲突均需复核。既有兼容插件也必须能定位相符的清单。

扫描默认仅生成待审清单。市场启用[自动投稿](docs/governance.md#自动投稿与绿色审核)后，可以从清单、技能文件和扩展声明生成市场条目。开发者可在仓库根目录用可选的 `hbs-marketplace.json` 补充展示信息，例如

```json
{
  "summary": "将笔记整理为待办清单",
  "category": "productivity-collab",
  "capabilities": ["Skill"],
  "authMode": "none",
  "authBadge": "无需登录"
}
```

仅接受上述五个字段作为展示建议。MCP 和渠道适配插件需明确声明 `authMode`。如提供 `capabilities`，其内容须与从实际文件和清单识别的能力一致。其他字段遵循[条目规范](schema/catalog-entry.v1.schema.json)。安装来源由市场固定到扫描的提交，精选由维护者决定。无法生成合规条目时可以补充信息后等待下一轮扫描，也可以直接提交 PR。多插件仓库、其他兼容格式或远程 MCP 仍可按以下方式投稿。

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

正式发布要求 GitHub 来源填写完整提交 SHA，外部 ZIP 填写 SHA-256，stdio 的启动包须使用精确版本。详见[发布约束](docs/governance.md#发布约束)。

```bash
npm run check
```

确保校验、单测和构建全部通过后提交 PR。
