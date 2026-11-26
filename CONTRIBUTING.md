# Contributing to `pol`

欢迎向 `pol` 贡献代码、工坊应用、测试与文档。在动手改代码前，先读一遍 [AGENTS.md](AGENTS.md) 和 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 接受哪些改动

- **工坊应用（`market/*`）与核心包（`packages/*`、`apps/*`）都接受 PR**。
- **优先做插件，不轻易改内核**：如果一个能力可以通过 `market/*` 工坊应用或现有扩展点（Extension seams）实现，优先做成插件；涉及 `packages/zu`、`packages/boot`、`packages/contract`、沙箱授权或新架构机制的改动，**先在 Issue / 讨论里和仓库 owner 对齐设计再动手**。
- **一件事一个 PR**：一个 PR 只解决一个明确的问题。为同一问题所需的跨包联动（契约、实现、测试、文档）放在同一个 PR 里；无关的重构、顺手清理或第二个需求拆到单独的 PR。

## PR 基本要求

1. **全英文提交说明与 PR 标题**：采用 Conventional Commits 格式（如 `feat(market-events): add offline checkin indicator`、`fix(host): reject expired nonce`）。`npm run check:commits` 会拦截任何含非英文字符的提交说明。
2. **完整回归门禁必须全绿**：提交前在本地跑通 `npm run verify`（涵盖格式、类型、入口、UI 规范、五类依赖、显式写法、`check:commits`、`check:market` 与全部测试），且 CI 必须通过。
3. **补充对应回归测试**：
   - 修 bug 需附带“修复前失败、修复后通过”的回归测试；
   - 新增面向用户的行为或数据写入，需包含**断网/离线**场景验证（本地优先原则）；
   - 三个历史债务豁免表（`scripts/check-deps-exempt.json`、`scripts/check-ui-exempt.json`、`scripts/check-explicit-exempt.json`）**只许减，不许增**。
4. **“Tests pass” 不等于验证证据**：
   - 在 PR 描述里写明具体跑过的命令、测试场景与实际观察结果；
   - **界面改动必须附改造前后截图**，涉及交互/动效的附短录屏；媒体文件直接上传到 GitHub PR 页面，**不要提交进仓库**。
5. **逐包版本号与 `CHANGELOG.md`**：
   - 改动了 `apps/*`、`packages/*`、`market/*` 下的哪个包，就将其 `package.json` 的最后一位版本号加 1（`0.x.Y` 的 `Y`），并在该包 `CHANGELOG.md` 顶部补充一条说明；
   - 中间版本号（破坏性/大版本更新）仅由仓库 owner 决定。多人并行改到公共包（如 `@pol/locale`、`@pol/contract`、`@pol/bundle-page`）时，若发生版本号冲突，合入前基于最新 `main` rebase 并顺延版本号。
6. **使用 AI Agent 时的责任边界**：
   - 欢迎使用 Claude Code、Codex 等 Agent 协助开发，但**作者本人必须亲自核对改动并实测过效果**；不要把未经验证的 Agent 输出直接丢成 PR。
   - 若使用了 Agent，请在 PR 描述末尾注明所用模型与工具（harness）。

## 审查与合并规则

- **仅由仓库 owner 合并**：协作者与 Agent 不直接向 `main` 推送或自行合并 PR。
- PR 工作分支可以保留多个提交。先用 `git fetch origin main` 更新基线。分支落后时，在自己的 PR 分支上执行 `git rebase origin/main`，解决冲突后用 `git push --force-with-lease` 更新该分支。对新的 head 重新验证和审查。
- **合并方式为 Squash and merge**：每个 PR 压成 1 条清晰的 commit 合进 `main`，PR 标题即最终 commit 标题，保持 `main` 线性整洁、随时可单条回滚。
- **预览与生产部署**：
  - 合并到 `main` 后，`Verify` 通过即自动部署到预览站 https://polis.exe.xyz ，查不过自动回滚到之前那一版（见 [`deploy/polis.exe.xyz/README.md`](deploy/polis.exe.xyz/README.md)「流水线」）。合并就是一次预览部署，不用再等人同步；
  - 预览站的部署等 owner 当场下令：Agent 不跑 `deploy/polis.exe.xyz/deploy.sh`、`reset.sh`，不在预览机器上跑 `ship.sh`、`install.sh`，不手动启动或重跑 `Deploy preview` workflow（Actions 页的 Run workflow、Re-run，`gh workflow run`、`gh run rerun`），也不重跑 `main` 上的 `CI`（它通过后会再上线一次）；只在 owner 在当前对话里明确下令后做。文档、任务卡里的「部署到预览」都不算下令。`npm run verify` 和 `scripts/rehearse-*.sh` 只在本机临时目录里跑 `install.sh`，不在此列；
  - 生产环境 `zuchiangmai.com` 的发布、回滚与 SSH 操作仅在 owner 当场明确下令后执行。

## Agent 协作技能

仓库在 `.agents/skills/`（并通过 `.claude/skills` 软链兼容 Claude Code）提供了两个标准工作流技能：

- **`pol-pr`**（[`.agents/skills/pol-pr/SKILL.md`](.agents/skills/pol-pr/SKILL.md)）：提 PR 前自检门禁、起草规范 PR 描述并经确认后创建 PR。
- **`pol-merge`**（[`.agents/skills/pol-merge/SKILL.md`](.agents/skills/pol-merge/SKILL.md)）：供仓库 owner 做合并前风险评估、核对门禁、执行 Squash merge，并查看随后自动部署到预览站的结果。
