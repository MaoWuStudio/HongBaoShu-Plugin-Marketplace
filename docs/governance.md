# 市场发现、热门榜与审核治理规范

本文档说明 [鸿宝书官方插件市场](../README.md) 的候选扫描、热门榜折算、自动投稿与绿色审核、紧急处置指令及发布版本固定规则。投稿操作步骤见 [CONTRIBUTING.md](../CONTRIBUTING.md)。

## 候选发现与热门榜

维护者可在本地通过已登录的 GitHub CLI 运行 `npm run discover`，生产环境由 `discover.yml` 每三小时（UTC 第 17 分钟）以只读权限扫描公开指标与 `hbs-plugin` 候选，不检出或执行任何第三方代码：

- **候选分级**：`.tmp/discovery/review.json` 将新发现仓库标为 `new`、缺少固定提交的存量来源标为 `baseline`、上游默认分支 HEAD 前进的条目标为 `update`。审核者核对仓库与所有者的数字 ID、提交历史、实际分发内容及[内容与版本审核规则](../CONTRIBUTING.md#内容与版本审核)。
- **故障隔离**：`.tmp/discovery/metrics.json` 仅采集已收录公开 GitHub 仓库的指标；单仓读取失败仅跳过该仓候选，Topic 搜索不完整时整批停止写入，采集异常不会导致已收录条目下架。
- **公开热门榜算法**：运行 `npm run build:hot` 输出 `hot.v1.json`（可在 `.tmp/discovery/preview/index.html#hot` 预览）。榜单仅反映关联仓库的公开活跃度与文档完整度，不支持人工精选加分：

| 维度 | 满分 | 折算规则 |
| --- | ---: | --- |
| 关注度 | 50 | Stars 35 分（半分点 256），Forks 15 分（半分点 32），按 `√数量 / (√数量 + √半分点)` 折算 |
| 维护活跃度 | 30 | 以采集时刻为基准，距最近推送每满 120 天分值减半 |
| 使用说明完整度 | 20 | 使用示例、包含内容、配置前提、工具说明四项各占 5 分 |

正式发布前按条目 ID 比对上一版分发快照：非治理移除缩减超过 20%（`HBS_MAX_DROP_PERCENT`）或目录为空时立即熔断；确需大规模下架须在手动运行工作流时填入当前 `main` 完整 SHA（`confirm_drop_sha`）。设置 `HBS_PAUSE_PUBLICATION=true` 可暂停目录发布与自动合并，独立撤销清单仍可更新。

### 首次版本迁移

首发沿用 HBS 客户端已内置收录的 15 个 GitHub 来源和 3 个 npm 启动包。仅这批存量条目免于重复建单，经 `npm run verify:candidates` 与 `npm run stage:candidates` 核验后将完整 Git 提交 SHA 与 npm 版本精确固定到市场条目（记录为存量沿用）。后续新增与更新均执行[内容与版本审核](../CONTRIBUTING.md#内容与版本审核)。

## 自动投稿与绿色审核

### 发布者身份与兼容清单

工作室自研来源按组织数字 ID 核对；已核实的第三方上游仓库在 [publishers.mjs](../scripts/lib/publishers.mjs) 中登记条目 ID、仓库全名及仓库与所有者的数字 ID，数字身份变化时立即暂停自动流程并转人工完整重审。社区条目不能自行声明认证。

多技能共享根目录时按声明的技能文件逐项检查；仅对已核实来源允许根目录 `CLAUDE.md` 作为指向同目录普通文件 `AGENTS.md` 的符号链接别名（目标正文单独审核），仓内托管 ZIP 严禁包含任何符号链接。

### 模拟与生产配置

本地运行 `npm run simulate` 可在无凭据、无网络下模拟完整投稿、审核与构建。生产环境的自动建单与自动合并默认关闭，仅在公开仓库 `main` 分支按需分步启用：

1. **专用凭据隔离**：使用仅安装于本仓库的市场 GitHub App（`Contents` 与 `Pull requests` 读写权限，存入 `HBS_MARKET_APP_CLIENT_ID` 与 `HBS_MARKET_APP_PRIVATE_KEY`），与审核账号严格分离。
2. **自动建单（`HBS_AUTO_PR=true`）**：每插件同时只处理一份机器人 PR，仅增改单个 `entries/<id>.json` 并固定 40 位 Git commit（内部字段 `githubIdentity` 不随目录分发），不覆盖人工 PR。
3. **审核绑定（`HBS_REVIEWER_ID`）**：独立审核账号核实源码后将正式 `APPROVE` 绑定到 PR 当前 head，并在审核正文末尾单独写 `HBS-GREEN <上游完整40位SHA>`。
4. **自动合并（`HBS_AUTO_MERGE=true`）**：复核数字身份、预期文件内容、当前 head、最新绿色审核与 CI 通过且无管理员修改请求后，squash 合并至 `main` 并触发 `publish-catalog.yml`。

## 举报与紧急处置

普通违规使用[举报表单](../.github/ISSUE_TEMPLATE/report-plugin.yml)，安全证据走[私密安全报告](https://github.com/MaoWuStudio/HongBaoShu-Plugin-Marketplace/security/advisories/new)或 `security@maowu.studio`，申诉使用[申诉表单](../.github/ISSUE_TEMPLATE/appeal.yml)。

所有限制以 [moderation/revocations.v1.json](../moderation/revocations.v1.json) 为准，绑定 `catalog-dist/moderation-targets.v1.json` 中的 64 位目标摘要，使用三段式指令 `<指令> <插件ID> <64位目标摘要>`：

| 指令 | 触发方式 | 处置效果 |
| --- | --- | --- |
| `HBS-RESOLVE` | `report` 工单下的审核评论 | 核实无违规，关闭普通举报，不改变分发 |
| `HBS-HOLD` | `report` 工单下的审核评论 | 暂停后续自动投稿与更新，保留当前固定版本 |
| `HBS-SUSPEND` | `report` 工单下的审核评论 | 暂停市场展示与新安装，不停用本机已有安装 |
| `HBS-REVOKE` | `report` 工单下的审核评论 | 停止分发，并通知客户端撤销该安装来源信任 |
| `HBS-BLOCK` / `HBS-UNBLOCK` / `HBS-RESTORE` | 独立管理员通过 Actions 手动执行 | 来源封禁、解封或人工复核后恢复上架 |

## 发布约束

`publish-catalog.yml` 仅允许从当前远端 `main` 提交构建并更新 `catalog-dist`。`npm run build:release` 强制校验全部条目均已固定不可变来源：

- `github` 来源填写完整 40 位提交 SHA；外部 `zip` 填写 64 位 SHA-256；仓内托管插件由构建器生成确定性 ZIP 摘要。
- `mcp-stdio` 明确固定启动包版本（如 `npx -y @org/tool@1.2.3` 或 `uvx tool@1.2.3`）。
- 客户端默认同步 `catalog-dist` 分支的 `catalog.v1.json` 与 `browser-extensions.v1.json`（支持 `MARKETPLACE_BASE_URL` 及 `HBS_MARKETPLACE_*` 环境变量覆盖）。
