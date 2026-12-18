## 插件投稿清单 / Plugin Submission Checklist

- 插件 ID / Entry ID：`entries/<id>.json`
- 类型 / Type：
  - [ ] 外部 GitHub 插件仓库（`source.kind: "github"`）
  - [ ] 标准远程 MCP 服务（`source.kind: "mcp-http"`）
  - [ ] 标准本地 stdio MCP（`source.kind: "mcp-stdio"`）
  - [ ] 仓内托管插件包（`source.kind: "hosted-plugin"`，目录位于 `plugins/<slug>/`）

### 自检项
- [ ] 插件及其附带内容不提供绕过 AI 安全限制的提示词、工具或服务
- [ ] 已说明待审核的准确版本、提交或安装包摘要，更新投稿附上与上一版的差异
- [ ] 已在本地运行 `npm run check`（校验 + 单测 + 构建全部通过）
- [ ] 所有链接均使用官方 `https://` 地址，不含私密凭据或内网地址
- [ ] `entries/<id>.json` 文件名与 `id` 字段完全一致
- [ ] 已补充 `en-US` / `zh-CN` 双语说明（可选但强烈推荐）
