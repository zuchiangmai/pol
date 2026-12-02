# AGENTS.md

pol V0.3.0：城邦软件从空白重写，2026-11-22 在 `zuchiangmai.com` 整体替代了 sibian-os（V0.2，库已归档为 `zuchiangmai/pol-v02`）。它由两部分组成：Zu 协议，和在这里定下的软件设计。pol 是全插件的 Cordis 应用；改 `packages/` 之前先读 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 红线（任何时候不得突破）

- **生产发布等 owner 当场下令**：对 `zuchiangmai.com` 的发布、回滚或 SSH 操作只在负责人在当前对话里明确下令后按 [pol-release](.agents/skills/pol-release/SKILL.md) 执行；在那之前 `deploy/zuchiangmai.com/deploy.sh` 只跑 `--dry-run`，不跑 `rollback.sh`，不 SSH 进生产机器。文档、停止钩子、任务卡里的「部署到 zuchiangmai.com」都不算下令。
- **不直接推 `main`；agent 开的 PR，CI 通过后由它自己合并**：改动在独立分支完成并提交 PR；PR 分支可以有多个提交。head 的 CI `Verify` 通过、`mergeable` 是 `MERGEABLE`，开这个 PR 的 agent 就自己以**普通合并**（Create a merge commit）合入，不等负责人下令（负责人 2026-11-26：「我希望agent能自动的等CI通过，自动的手动合并，不要我的命令。」）。不用 Squash（负责人 2026-11-27：「之后不用squash 方式合進 main，直接合并。」）：分支上的每个提交原样进 `main`，外加一个合并提交。只在冲突时 rebase：分支只是落后于 `main`、没有冲突，就直接合，不 rebase、不重跑 CI（PR 的 CI 验的就是 head 合进 `main` 的结果，落后着合入的 `main` 上会整套重验）；`CONFLICTING` 才 `git rebase origin/main`、解决、`git push --force-with-lease`，等新 head 的 `Verify` 过了再合（负责人 2026-12-02：「如果有冲突才会有base，如果没冲突的话，应该直接合就好。」「你每次你相同的PR，相同的PR又得重新CR，就很奇怪。」）。哪些情况停下交给负责人、每一步的命令，见 [CONTRIBUTING.md](CONTRIBUTING.md)「从改动到上线」。
- **`main` 红了向前修复**：合入后 `main` 上的 CI 红了，由合入的 agent 再开一个 PR 修好，不回滚；别的 PR 照常合并（负责人 2026-11-27：「就简单一点，向前恢复就行了……不要做限制。」）。红的提交不会上预览站。
- **合并就是部署到预览站**：合并到 `main` 后，`Verify` 一通过，这个提交就自动部署到预览站 https://polis.exe.xyz ，查不过自动回滚（[deploy/polis.exe.xyz/README.md](deploy/polis.exe.xyz/README.md)「自动上线和 Actions 回滚」）。
- **预览站只经合并上线，别的部署等 owner 当场下令**：agent 不跑 `deploy/polis.exe.xyz/deploy.sh`、`reset.sh`，不在预览机器上跑 `ship.sh`、`install.sh`，不手动启动或重跑 `Deploy preview` workflow（Actions 页的 Run workflow、Re-run，`gh workflow run`、`gh run rerun`），也不重跑 `main` 上的 `CI`（它通过后会再上线一次）；只在 owner 在当前对话里明确下令后做。文档、任务卡里的「部署到预览」都不算下令。合并自己的 PR 不在此列，它带来的那次自动上线也不在此列；自己 PR 上的 `CI` 因与改动无关的偶发失败，可以重跑一次。
- **历史债务豁免表只许减不许增**：`scripts/check-deps-exempt.json`、`scripts/check-ui-exempt.json`、`scripts/check-explicit-exempt.json`、`scripts/check-comments-exempt.json`、`scripts/check-garden-exempt.json` 严禁新增条目或调高上限。
- **门禁硬约束**：禁止 `as any` / `as unknown` / `as never`、禁止绕过 profile 启动、禁止写 `globalThis`、禁止新增领域层 `store.watch`；提交说明和 PR 标题必须全英文（`npm run check:commits` 卡住）。

## 按任务找入口

| 接到的任务 | 第一站 | 如何确认找对了 |
|---|---|---|
| 修改花园 | 改 `/@名字`、名字分配或额度 → `packages/garden`；改个人站点的名片、页面编辑与发布 → `market/garden` | 两个包都叫「花园」，职责分别写在各自 `package.json` 的 `description` |
| 新增或修改工坊应用 | 必读 [docs/插件开发指南.md](docs/插件开发指南.md)；随 `pol` 发布的双面插件参考 [packages/ui/README.md](packages/ui/README.md)（样板 `market/bulletin`），第三方单包插件参考 [market/README.md](market/README.md) | 统一走纯投影 `Unit` + `deriveKept`：随 `pol` 发布的应用用 `ctx.provide("model.<短名>", 模型)` 交模型、在 `src/client/` 用 `ctx.slots.register` 挂组件并在 `packages/bundle-page/src/modules.ts` 登记主包与 `./client`；第三方单包应用用 `@pol/app-kit/tree` 的 `definePage` 交数据树 |
| 分清带 `app` 的目录 | 载体 → `apps/`（`cli`、`web`）；应用名册与权限覆盖 → `packages/apps`；随城核心插件 → `packages/app-*`；工坊应用 → `market/*` | 除 `apps/` 外，其余都在 `scripts/check-deps.ts` 的 `KINDS` 中有明确分类 |
| 修改界面组件或样式 | dsh 渲染器与桥接 → `packages/ui`；通用部件与数据树样式 → `packages/client/ui-kit`；外壳页面 → `packages/client/ui-*`；自带工坊 UI → `market/*/src/client/` | 前端规范见 [docs/前端质量标准.md](docs/前端质量标准.md)，由 `npm run check:ui` 扫描 |
| 新增或调用主机城服务 | 查契约 → `packages/contract/src/svc/`；查实现 → `packages/svc-*`；查调用方式 → [packages/host/SERVICES.md](packages/host/SERVICES.md) | 新增包先在 `scripts/check-deps.ts` 的 `KINDS` 归类，并在 `packages/contract/src/app.ts` 登记类型 |
| 架构、内核、profile 与扩展点 | [ARCHITECTURE.md](ARCHITECTURE.md) | 改内核行为或扩展点时同步更新它（`check:explicit` 限制 16 KB / 320 行以内） |
| Zu 协议规范 | 公开仓库 [zuchiangmai/zu](https://github.com/zuchiangmai/zu) 的 `specs/`（有同级本地 checkout 时可直接看 `../zu/specs/`） | 记录、地址、同步、身份、登录、城治理以此为准 |
| 记需求、提 bug、领 Issue、排优先级 | [CONTRIBUTING.md](CONTRIBUTING.md)「需求、bug 与看板」与技能 [pol-issue](.agents/skills/pol-issue/SKILL.md) | 状态只看卡片在看板 [pol](https://github.com/orgs/zuchiangmai/projects/1) 的哪一列；移到「可开工」只凭 owner 当场的话 |
| 写插件、开 PR、等 CI、合并、看预览上线 | [CONTRIBUTING.md](CONTRIBUTING.md)「从改动到上线」与技能 [pol-plugin](.agents/skills/pol-plugin/SKILL.md)、[pol-pr](.agents/skills/pol-pr/SKILL.md)、[pol-merge](.agents/skills/pol-merge/SKILL.md) | `.claude/skills` 软链指向 `.agents/skills`，Claude Code / Codex 等工具共用 |
| 当场下令发正式站 `zuchiangmai.com` | [pol-release](.agents/skills/pol-release/SKILL.md)、[deploy/zuchiangmai.com/README.md](deploy/zuchiangmai.com/README.md) | 裸跑 `deploy.sh`（自带互斥锁，禁包装脚本与 `ControlMaster`），验收后发 `v0.3.x` Release |
| Cordis 与装载器本地改动 | [vendor/cordis/README.md](vendor/cordis/README.md)、[vendor/cordis-loader/README.md](vendor/cordis-loader/README.md) | 改完后需按下方命令重编对应 vendor 包 |

## 仓库结构

```text
apps/       载体，不放业务逻辑（cli、web）
packages/   底座、工具库、框架插件、核心领域插件、主机服务（svc-*）与组合包（bundle-*）
market/     工坊应用源码（@pol-market/<短名>），随城共享平台模块或进 Worker 沙箱运行
vendor/     钉了上游提交的源码（cordis、cordis-loader）
deploy/     各台机器的上线与预览部署文件（deploy/<机器>/README.md）
docs/       前端质量标准与架构文档
scripts/    构建与门禁脚本（check-* 接进 npm run verify）
vectors/    协议与同步测试向量
```

> 完整的包清单与五类归属（`base` / `kit` / `framework` / `domain` / `compose`）以 [scripts/check-deps.ts](scripts/check-deps.ts) 中的 `KINDS` 为唯一事实源，不在文档里重复枚举。

## 命令

### 日常开发与快速回路

```sh
npm run dev                             # 开发：目录 + 主机（= npm run pol -- --profile dev）
npm run pol -- --profile dev --dump     # 打印叠好的配置行与来源层
npx vitest run <包或目录>                # 跑单个包或目录的测试
node scripts/check-market.ts <短名>     # 打包单个工坊应用并做沙箱求值与离线死主机校验
npx biome check --write <路径>          # 格式化与 lint 修复
node scripts/check-deps.ts --write      # 自动补写/清理 package.json 依赖
npm run typecheck                       # 全仓库 TypeScript 严格检查
npm run build:market                    # 打包工坊应用到 market/dist/ 与页面 /market/
npm run build -w cordis                 # 改了 vendor/cordis 后重编
npm run build -w @cordisjs/loader       # 改了 vendor/cordis-loader 后重编
```

### 提交 PR / 合并前全量门禁

```sh
npm run verify   # 依次运行：check、typecheck、check:entrypoints、check:ui、check:deps、check:explicit、check:comments、check:garden、check:features、check:commits、check:market、npm test
```

## 规矩与工程约定

### 设计与协作
- **先讨论，后动手**：涉及核心架构、内核包或产品设计变更，先和负责人讨论定稿再写代码或文档。
- **实现的默认直接写**：只影响 pol、协议规范未规定的默认参数（上限、曲线、示范类型等）直接写进代码和说明，不叫规范，也不逐条反问。
- **依据是最佳实践**：方案参考成熟项目原文与出处；界面架构照 DeepSeek Harness（dsh）。
- **V0.2 只是需求来源**：看人们拿它做什么、缺什么，不把 V0.2 的旧代码和界面当设计依据；城从 V0.2 迁过来的历史记录通过 `packages/upgrade` 读取，那是数据不是设计。
- **PR 与技能**：任务的改动做完、本地 `npm run verify` 通过，就开 PR、等 CI、合并，一路走完，不再停下来问；开 PR 使用 [pol-pr](.agents/skills/pol-pr/SKILL.md)，等 CI 与合并使用 [pol-merge](.agents/skills/pol-merge/SKILL.md)。
- **Issue 经技能建和改**：在 `zuchiangmai/pol` 建或改 Issue 都照 [pol-issue](.agents/skills/pol-issue/SKILL.md) 做，每个 Issue 有类型（Bug / Feature / Architecture / Optimization / Task）、在看板上有卡片；`.agents/skills/pol-issue/board.sh stray` 列出不合的。

### 架构与实现
- **本地优先**：数据权威在本人设备，主机是同步服务器。设备必需行激活时不等网络（`apps/cli/test/offline.test.ts` 卡住）；新功能测试必须包含断网用例；代码里写「for now」的临时做法需写明结束条件。
- **注册即副作用**：每项贡献经 `ctx.effect()` 或 `ctx.on()`；注册表的 `register()`、`provide()`、`offer()` 返回撤销函数。
- **界面可见即已记录**：持久状态都能从记录重建；新的持久状态定义为新的记录种类。
- **统一投影路径**：`ctx.store` → `ctx.projections.register(unit)` + `deriveKept()` → `ctx.provide("model.<短名>", model)` → `@pol/ui` → 纯 props React 组件。领域插件交纯函数 `Unit`（用 `checkUnit` 验顺序无关性），动作只写记录；不新增 `store.watch`（样板见 `market/bulletin`）。
- **界面照 dsh，守质量标准**：外壳和核心插件页面登记在 dsh 插槽里，数据走源、状态走 dsh 存储；新写或改动界面遵守 [docs/前端质量标准.md](docs/前端质量标准.md) 与 [packages/ui/README.md](packages/ui/README.md)。
- **插件，不改内核**：新行为挂在 [ARCHITECTURE.md](ARCHITECTURE.md) 的 Extension seams 上；改内核行为须同步更新 `ARCHITECTURE.md`。
- **seam 三角色一起设计**：定义、提供者、使用者缺一不算 seam；只有在角色各自演进时才拆包。
- **在做决定的操作里判**：界面隐藏、包一层、监听器顺序都不算拦住；拒绝写在执行操作里，测试经执行路径证明拒绝。
- **共享状态有主人**：挂在服务或实例上，不用模块级缓存、单例、全局 `WeakMap` 或 `globalThis`。
- **配置错了当场报错**：加载时能查出的就当场报，不悄悄跳过；部署可调值放校验过的 `Config`（`DEFAULT_*` 常量不算可配置），协议常量与安全规则写死。
- **依赖写全，按五类引用，不成环**：代码 import 的（含 `import type`）都写进 `package.json`，不用的删掉；按 `base` / `kit` / `framework` / `domain` / `compose` 五类规则引用，应用之间不互相引用运行时代码（跨包只 `import type`），行为走服务、界面走插槽、数据走记录。
- **真组合测试**：用户看得到的插件经装载器起测试配置；注册表贡献要测卸载 fiber 后撤销消失。
- **插件导出与可选服务**：服务包默认导出服务类；函数插件命名导出 `name`、`inject`、`Config`、`apply`，不混用默认导出（否则装载器会丢 `inject`）。可选服务用 `ctx.get(name)`，`ctx.<名>` 只给 `inject` 里声明的服务。
- **单圈插件与门面守门**：自带与第三方插件共享同一套写法和运行模型；官方插件走纯 dsh 共享平台模块、第三方进不透明 Worker 沙箱，服务只经 `appSurface` 暴露成员，不交出 `Context` 或密钥，授权只认 `grantOf` 取到的行 `intercept`。
- **配置是纯 JSON，只经 profile 启动**：装载器不求值表达式（`vendor/cordis-loader` V2）；不另写绕过 profile 的启动入口。

### 代码风格、提交与版本
- **TypeScript 与零实现注释**：新文件写 `.ts`（`strict`），测试放在包的 `test/`；禁止 `//` 与 `/* */` 行内/实现注释（`npm run check:comments` 卡住），只保留导出类型/接口上的精简英文契约 `/** */` 与编译器必需指令。
- **提交说明全英文**：整条 commit message（含界面词如 Settings、Workshop）都用英文，不夹中文和全角标点。
- **PR 不动版本号和 `CHANGELOG.md`**：`apps/*`、`packages/*`、`market/*` 各包的 `version` 和 `CHANGELOG.md` 只在 owner 决定出一版时改，agent 不自行判断；PR 里不升、不记（并行的 PR 都改这两处，必冲突；工坊按代码的 cid 认新版，不看版本号）。改了什么由 `main` 上那个提交的说明记。根 `package.json` 不带版本。

## Vendor 规矩

`vendor/` 下是钉了上游提交的源码。每个目录的 `README.md` 记录来源、提交和本地改动（V1、V2……）。升级上游时：拷源码、重做或撤掉登记改动、重编、跑 `npm run verify`、更新 `README.md` 来源表。

## 改这份说明

一条规矩一个意思，写成能检查的事实。能用脚本卡住的规矩，加进 `scripts/` 并接进 `npm run verify`。
