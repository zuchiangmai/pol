# Contributing to `pol`

欢迎向 `pol` 贡献代码、工坊应用、测试与文档。在动手改代码前，先读一遍 [AGENTS.md](AGENTS.md) 和 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 接受哪些改动

- **工坊应用（`market/*`）与核心包（`packages/*`、`apps/*`）都接受 PR**。
- **优先做插件，不轻易改内核**：如果一个能力可以通过 `market/*` 工坊应用或现有扩展点（Extension seams）实现，优先做成插件；涉及 `packages/zu`、`packages/boot`、`packages/contract`、沙箱授权或新架构机制的改动，**先在 Issue / 讨论里和仓库 owner 对齐设计再动手**。
- **一件事一个 PR**：一个 PR 只解决一个明确的问题。为同一问题所需的跨包联动（契约、实现、测试、文档）放在同一个 PR 里；无关的重构、顺手清理或第二个需求拆到单独的 PR。

## 需求、bug 与看板

需求、bug、设计讨论和调研只记在本仓库的 Issue 里；看板是组织的 Project [pol](https://github.com/orgs/zuchiangmai/projects/1)，读的就是这些 Issue，没有另一份要同步。

- **提**：用 Bug / Feature / Task 表单，或把原话交给 agent（技能 `pol-issue` 问清、查重、建 Issue、提议优先级）。
- **状态只看卡片在哪一列**：待分拣 → 可开工 → 进行中 → 完成。移到「可开工」并定优先级（P0–P3）只由仓库 owner 做；评论和标签都不算放行。标签只有 `needs-info`：在等提出人补充。
- **做**：从「可开工」里领，指派给自己并移到「进行中」；PR 正文写 `Closes #N`，合并后 Issue 自动关闭，卡片进「完成」。

## PR 基本要求

1. **全英文提交说明与 PR 标题**：采用 Conventional Commits 格式（如 `feat(market-events): add offline checkin indicator`、`fix(host): reject expired nonce`）。`npm run check:commits` 会拦截任何含非英文字符的提交说明。
2. **完整回归门禁必须全绿**：提交前在本地跑通 `npm run verify`（涵盖格式、类型、入口、UI 规范、五类依赖、显式写法、`check:commits`、`check:market` 与全部测试），且 CI 必须通过。
3. **补充对应回归测试**：
   - 修 bug 需附带“修复前失败、修复后通过”的回归测试；
   - 新增面向用户的行为或数据写入，需包含**断网/离线**场景验证（本地优先原则）；
   - 三个历史债务豁免表（`scripts/check-deps-exempt.json`、`scripts/check-ui-exempt.json`、`scripts/check-explicit-exempt.json`）**只许减，不许增**。
4. **“Tests pass” 不等于验证证据**：
   - 在 PR 描述里写明具体跑过的命令、测试场景与实际观察结果；
   - **界面改动必须附改造前后截图**，涉及交互/动效的附短录屏；媒体文件直接上传到 GitHub PR 页面，**不要提交进仓库**。Agent 传不了媒体时，在 Verification 里写清它在浏览器里看到了什么（宽度、明暗、地址、量到的时间），并写明没附截图；这不挡合并。
5. **逐包版本号与 `CHANGELOG.md`**：
   - 改动了 `apps/*`、`packages/*`、`market/*` 下的哪个包，就将其 `package.json` 的最后一位版本号加 1（`0.x.Y` 的 `Y`），并在该包 `CHANGELOG.md` 顶部补充一条说明；
   - 中间版本号（破坏性/大版本更新）仅由仓库 owner 决定。多人并行改到公共包（如 `@pol/locale`、`@pol/contract`、`@pol/bundle-page`）时，若发生版本号冲突，合入前基于最新 `main` rebase 并顺延版本号。
6. **使用 AI Agent 时的责任边界**：
   - 欢迎使用 Claude Code、Codex 等 Agent 协助开发，但**改动必须有人或 agent 亲自核对并实测过效果**；不要把未经验证的输出直接丢成 PR。Agent 自己开、自己合并的 PR，实测由它自己做，写进 Verification；没测到的照实写。
   - 若使用了 Agent，请在 PR 描述末尾注明所用模型与工具（harness）。

## 审查与合并规则

- **谁合并**：Agent 开的 PR，由开它的 agent 在 CI 通过后自己合并，不等负责人下令（负责人 2026-11-26：「我希望agent能自动的等CI通过，自动的手动合并，不要我的命令。」）。人开的 PR、别人开的 PR，由仓库 owner 合并，或 owner 在对话里让 agent 用 `pol-merge` 合并。谁都不直接向 `main` 推送。
- PR 工作分支可以保留多个提交。先用 `git fetch origin main` 更新基线。分支落后时，在自己的 PR 分支上执行 `git rebase origin/main`，解决冲突后用 `git push --force-with-lease` 更新该分支。对新的 head 重新验证和审查。
- **合并方式为 Squash and merge**：每个 PR 压成 1 条清晰的 commit 合进 `main`，PR 标题即最终 commit 标题，保持 `main` 线性整洁、随时可单条回滚。
- **预览与生产部署**：
  - 合并到 `main` 后，`Verify` 通过即自动部署到预览站 https://polis.exe.xyz ，查不过自动回滚到之前那一版（见 [`deploy/polis.exe.xyz/README.md`](deploy/polis.exe.xyz/README.md)「流水线」）。合并就是一次预览部署，不用再等人同步；
  - CI 三步：`Gates`（门禁）、`Tests (n/4)`（测试分四份）、`Verify`（汇总，看它一项）。不落后于 `main` 合进去的 PR，`main` 上不重验（`scripts/ci-verified.ts`），一两分钟上预览站。
  - 除了合并带来的那次自动上线，预览站的部署等 owner 当场下令：Agent 不跑 `deploy/polis.exe.xyz/deploy.sh`、`reset.sh`，不在预览机器上跑 `ship.sh`、`install.sh`，不手动启动或重跑 `Deploy preview` workflow（Actions 页的 Run workflow、Re-run，`gh workflow run`、`gh run rerun`），也不重跑 `main` 上的 `CI`（它通过后会再上线一次）；只在 owner 在当前对话里明确下令后做。文档、任务卡里的「部署到预览」都不算下令。`npm run verify` 和 `scripts/rehearse-*.sh` 只在本机临时目录里跑 `install.sh`，不在此列；
  - 生产环境 `zuchiangmai.com` 的发布、回滚与 SSH 操作仅在 owner 当场明确下令后执行。

## 从改动到上线

Agent 接到一件任务，照下面一路走到预览站，中间不停下来问；只有标「停下」的地方交给负责人。仓库是私有的免费套餐，GitHub 的分支保护、必过检查和自动合并都用不了（`gh api …/branches/main/protection` 回 403），所以等 CI、合并都由 agent 自己做，规矩只靠这份文档和 `check-pr-base`。

1. **开分支**：任务来自 Issue 的，先照 `pol-issue` 领取。`git fetch origin`，从 `origin/main` 开自己的工作树和分支，不在别人的检出里改。
2. **改动**：代码、测试（修 bug 要有修之前失败的回归测试）、改到的包升版本并记 `CHANGELOG.md`，提交说明用英文。
3. **本地门禁**：`npm run verify` 全过。
4. **开 PR**（`pol-pr`）：落后 `main` 就先 rebase 再验一遍；推送，`gh pr create`。不用等谁确认。
5. **等 CI**（`pol-merge`）：`gh pr checks <num> --watch --fail-fast`。
   - 红了，先读日志：`gh run view <run> --log-failed`。是这个改动造成的，修好推上去，回到这一步。
   - 与改动无关的偶发失败（同样的错在 `main` 或别的 PR 上也出现过，这个 PR 没碰那里），重跑这个 PR 自己的失败作业一次：`gh run rerun <run> --failed`。再红就**停下**，报告给负责人。
6. **合并前自查**（`pol-merge` 第 2 节）：风险评为 `high`、有 `blocker`，或改到 `packages/zu`、`packages/boot`、`packages/contract`、沙箱授权（`grantOf`、`appSurface`）、记录形状、`vendor/`、`deploy/`、`.github/workflows/`，**停下**：写清风险，交给负责人决定合不合。
7. **合并**：再取一次 `origin/main`，`node scripts/check-pr-base.ts origin/main <head>`。落后就 rebase、`git push --force-with-lease`、回到第 5 步（几个 agent 同时合并时会这样）；绕三圈还合不进就**停下**。不落后就 `gh pr merge <num> --squash --delete-branch --match-head-commit <head>`。
8. **看上线**：`main` 上的 `CI` 先跑，过了 `Deploy preview` 才部署。`gh run list --workflow deploy-preview.yml --limit 3` 找到这次的运行，`gh run watch <run>`；`curl -fsS https://polis.exe.xyz/version.json` 看线上是哪个提交。红了，或 `main` 上的 `CI` 红了，都**停下**报告，不重跑、不手动部署。
9. **收尾**：删掉自己的工作树；报告 PR 链接、合并后的提交、部署运行的链接和结果、没核对的。

生产 `zuchiangmai.com` 不在这条路上：仍然只在负责人当场下令后发布。

## Agent 协作技能

仓库在 `.agents/skills/`（并通过 `.claude/skills` 软链兼容 Claude Code）提供了四个标准工作流技能，覆盖记需求、插件开发与上面第 3 到第 9 步：

- **`pol-issue`**（[`.agents/skills/pol-issue/SKILL.md`](.agents/skills/pol-issue/SKILL.md)）：把反馈记成 Issue、领取 Issue、照 owner 的话放行并定优先级。
- **`pol-plugin`**（[`.agents/skills/pol-plugin/SKILL.md`](.agents/skills/pol-plugin/SKILL.md)）：照 [`docs/插件开发指南.md`](docs/插件开发指南.md) 编写或重构本地优先纯投影插件（`projections.register` + `derive` + `views.show` / `slots.register`，或第三方单包 `definePage`）与 `checkUnit`、死主机离线门禁测试。
- **`pol-pr`**（[`.agents/skills/pol-pr/SKILL.md`](.agents/skills/pol-pr/SKILL.md)）：提 PR 前自检门禁、起草规范 PR 描述、推送并创建 PR，然后接着走 `pol-merge`。
- **`pol-merge`**（[`.agents/skills/pol-merge/SKILL.md`](.agents/skills/pol-merge/SKILL.md)）：等 CI、做合并前风险评估、执行 Squash merge，并查看随后自动部署到预览站的结果。Agent 合并自己开的 PR 不用等批准；合并别人的 PR 要 owner 在对话里要求。
