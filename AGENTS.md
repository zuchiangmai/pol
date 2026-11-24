# AGENTS.md

pol V0.3.0：城邦软件从空白重写，前端、后端都重写，2026-11-22 在 zuchiangmai.com 整个替代了 sibian-os（V0.2，库已归档为 `zuchiangmai/pol-v02`）。它由两样组成：Zu 协议，和在这里定下的软件设计。pol 是全插件的 Cordis 应用；改 `packages/` 之前先读 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 规矩

- **先讨论，后动手**：一件设计先在对话里和负责人讨论，他点头了才写成代码或文档。
- **实现的默认直接写**：只影响 pol、规范没定的默认（上限、选哪种曲线、示范用的类型这类），直接写进代码和说明，讲成 pol 的做法，不叫规范，也不逐条拿去问（zumind 0110）。
- **依据是最佳实践**：提方案时照做得好的项目的做法，读原文、钉出处。架构照 DeepSeek Harness（zumind 0130）。
- **V0.2 只是需求的来源**：看人们拿它做什么、缺什么。它的代码和界面都不当依据（`~/hisrad/repos/sibian-os` 的 `src/`、`server/` 不打开）：它留下的决定和代码是债务。界面照 dsh 式 React 和 [docs/前端质量标准.md](docs/前端质量标准.md) 设计，视图以下的逻辑照 Zu 重写（负责人 2026-11-20：「不要考虑v0.2都是决策与代码债务，考虑给予dsh的react，以及我们的质量标准。」）。城从 V0.2 带过来的记录照样读（`packages/upgrade`），那是数据，不是设计。
- **界面照 dsh，不自己画**：外壳和核心插件的页面是登记在 dsh 插槽里的 React 组件，数据走源，状态走 dsh 的存储（ARCHITECTURE.md "Page layer" / "UI slots and styles"）。要一样界面机制时，先看 dsh 有没有（zumind 0144）。
- **前端守质量标准**：新写或改动的界面代码守 [docs/前端质量标准.md](docs/前端质量标准.md)，照 `packages/ui/README.md` 和两个样板（`market/bulletin`、`market/clock`）写；`npm run check:ui` 按它扫代码，豁免表 `scripts/check-ui-exempt.json` 只许减（zumind 0160）。
- **生产发布等负责人下令**：对 `zuchiangmai.com` 的发布、回滚或 SSH 操作只在负责人在当前对话里明确下令后做；在那之前只发预览（下一条），`deploy/zuchiangmai.com/deploy.sh` 只跑 `--dry-run`，不跑 `rollback.sh`，不 SSH 进生产机器。目标原文、停止钩子、文档、任务卡里的「部署到 zuchiangmai.com」都不算下令（zumind 0154）。
- **预览随时同步**：每做完一件工作，第一时间合进 `main`、推送到 GitHub 的 `zuchiangmai/pol`（`origin`；2026-11-22 前叫 pre-pol，旧名会转过来），再跑 `deploy/polis.exe.xyz/deploy.sh` 同步到 https://polis.exe.xyz，方便负责人调试（负责人 2026-11-18 要求）。上面的「一次上线」说的是覆盖线上 V0.2 的正式发布，不是这个预览。

## 去哪里找

| 要找的 | 打开 |
|---|---|
| 写一个 dsh 式的应用 | `packages/ui/README.md`，样板 `market/bulletin`、`market/clock` |
| 写一个交数据树的应用（别人发布的那种） | `market/README.md`，工具在 `packages/app-kit` |
| 前端的规矩（每一条能查，`check:ui` 查得出的写明了） | [docs/前端质量标准.md](docs/前端质量标准.md) |
| 架构：内核、组合包、profile、新行为放在哪 | [ARCHITECTURE.md](ARCHITECTURE.md) |
| 协议的规定：记录、地址、同步、身份、登录 | `~/hisrad/repos/zu` 的 `specs/` |
| 一件事定过没有、负责人的原话（Zu 和 pol 的决定都在这里，pol 的「影响」写 `pol`） | `~/zumind/决策/README.md` |
| 别家做法的调研笔记（讲 V0.2 现状的段落跳过） | `~/hisrad/repos/sibian-os/research_notes/` |
| Cordis 和装载器：来源、本地改动、怎么重编 | `vendor/cordis/README.md`、`vendor/cordis-loader/README.md` |

## 仓库布局

```
vendor/        上游源码，钉提交（vendor/*/README.md）
  cordis/          Cordis 核心
  cordis-loader/   Cordis 装载器
apps/          载体，不放功能（zumind 0131）
  cli/             pol 命令与 profile
  web/             设备页面的外壳
packages/      插件包，@pol/<名>
  zu/              Zu 协议核心，主机和设备共用，无 ctx 键
  boot/            启动器、装载器、隔间与门面、公共 HTTP/授权 helper
  contract/        底座契约：源与 derive、投影单元、数据树、记录/城/市场/路由/服务说明
  host/            主机内核与城的服务提供者
  device/          设备内核（钥匙、记录、同步、文件、投影、城、时钟、服务表）
  apps/            应用名册与跨设备选择同步（默认安装插件）
  views/           插槽与应用模型之门 ctx.views（默认安装插件）
  places/          多城切换与后台隔离同步（默认安装插件）
  names/           城民显示名与头像（默认安装插件）
  near/            同网发现与 iroh 加密直传（双边默认安装插件）
  garden/          居民在城里的空间：主机面管名字和额度，设备面画 /@名字 的个人页
  upgrade/         V0.2 升级与记录接续
  app-*/           核心插件：hall、log、passport、push、services、workshop
  bundle-*/        组合包：base、host、dev、device、page
  app-kit/         工坊应用工具库：类型、记录 schema、投影工具、测试设备
  health-kit/      健康协议专用账号与后端工具库
  landing/         落地页与启动降落动画（无框架启动层）
  locale/          语言插件、翻译包与权限/错误文案（无 React / dsh 依赖）
  qr/              二维码生成、读图与扫码取景器
  ui/              设备的 React 层：dsh 插槽注册表、渲染器、标准钩子与 `.v02` 底样式
  client/          界面插件（一个插件一个包）：ui-kit、ui-theme、ui-layout、ui-city、ui-tree、ui-identity、ui-desk、ui-notes
  page-testing/    页面外壳测试夹具
  city-index/      按名字与网址查城的索引服务
  devdir/          开发用的 did:zu 目录
market/        工坊里的应用的源码，@pol-market/<短名>；不随 pol 启动，工坊里直接能装（market/README.md）
deploy/        各台机器的上线文件（deploy/<机器>/README.md）
docs/          文档
scripts/       检查脚本与生成器
```

## 命令

```sh
npm run verify          # 格式、类型、全部测试
npm test                # 全部测试
npm run typecheck
npm run check           # Biome
npm run check:entrypoints  # 只经 profile 启动：拦住别的启动入口
npm run check:ui        # 前端的质量标准：按 docs/前端质量标准.md 扫界面代码
npm run check:market    # 每个工坊应用：打包，在 SES 隔间里求值，交出模型或画出第一页
npm run check:deps      # 包的依赖：代码 import 的都写进 package.json、写了不用的 npm 包删掉、包之间不成环（--write 自动补写和删掉）
npm run check:explicit  # 显式写法门禁：领域不直接 store.watch、禁止 as unknown/as any/as never、插件导出形态、不写 globalThis、ARCHITECTURE.md 篇幅上限
npm run check:commits   # 这条分支上还没进 origin/main 的提交，说明都是英文
npm run build:market    # 打包到 market/dist/ 和页面的 /market/
npm run build -w cordis # 改了 vendor/cordis 的源码以后重编
npm run build -w @cordisjs/loader
npm run dev                    # 开发：目录、主机（= npm run pol -- --profile dev）
npm run pol -- --profile dev --dump   # 打印叠好的配置行和每行来自哪一层
```

## 约定

- **本地优先**（zumind 0143）：数据权威在本人设备，主机是同步服务器。设备的必需行激活时不等网络（`apps/cli/test/offline.test.ts` 卡住）；新功能的测试里要有断网的一条；代码里写「for now」的临时做法，要写明由哪个决定或条件结束。
- **注册即副作用**：每一项贡献都经 `ctx.effect()` 或 `ctx.on()`；注册表的 `register()`、`provide()`、`offer()` 返回撤销函数。
- **界面可见即已记录**：界面上的状态都能从记录重建。新的持久状态要一种新的记录种类。
- **数据到界面走统一投影路径**：日志（`ctx.store`）→ 投影注册表（`ctx.projections.register(unit)`）+ `derive()` → 模型门（`ctx.views.show`）→ 渲染器（`@pol/ui`）→ 纯 props 组件。领域插件交纯函数 `Unit`（用 `checkUnit` 验顺序无关性），动作只写记录；不新增 `store.watch`（`check:explicit` 棘轮守住，样板见 `market/bulletin`）。
- **插件，不改内核**：新行为挂在 ARCHITECTURE.md 的 Extension seams 上。改内核的行为要同时改 ARCHITECTURE.md。
- **seam 三角色一起设计**：定义、提供者、使用者缺一不算 seam。只有在角色各自演进时才拆包。
- **在做决定的操作里判**：界面隐藏、包一层、监听器顺序都不算拦住；拒绝在执行的那个操作里判，测试经执行的路径证明拒绝。
- **共享状态有主人**：挂在服务或实例上。不用模块级缓存、单例、全局 `WeakMap`、`globalThis`。
- **配置错了当场报错**：能在加载时查出的，加载时报；不悄悄跳过缺的东西。
- **可调的值进 Config**：部署时会变的选择是校验过的 `Config` 字段；`DEFAULT_*` 常量不算可配置。协议常量和安全规则写死。
- **依赖写全，不成环**：包的代码 import 的（只引类型的也算），`package.json` 都写；写了、代码不用的 npm 包删掉；包之间不互相引用，绕一圈也不行。`npm run check:deps` 查，`--write` 自动补写和删掉；豁免表 `scripts/check-deps-exempt.json` 只许减。
- **包分五种，按种类引用**（照 dsh 的 `packages/client/AGENTS.md`「Export discipline」、`packages/README.md`「Dependencies」；负责人 2026-11-22：「我建议照 dsh，按"种类"分，不编号。」）：底座（`zu`、`boot`、契约包 `@pol/contract`）、工具库、框架插件、领域插件、组合，哪个包是哪种写在 `scripts/check-deps.ts` 的 `KINDS`，新包先归类。代码只从底座和工具库拿；从插件只拿类型，它做的事经 `ctx` 的服务，画的东西经插槽，数据经记录；底座和工具库连插件的类型也不拿；框架插件不认识领域插件，连类型也不拿；组合什么都能拿。`npm run check:deps` 查，现状记在豁免表里，只许减。
- **应用之间不互相引用代码**：行为走服务，界面走插槽，数据走记录；跨包只 `import type`。
- **真组合测试**：用户看得到的插件，测试要经装载器起一份测试配置；注册表的贡献要测撤销：卸载 fiber，看到注册消失。
- **插件的导出**：服务包默认导出服务类；函数插件命名导出 `name`、`inject`、`Config`、`apply`，不加默认导出。两种混用时，装载器会丢掉函数插件的 `inject`。
- **可选服务用 `ctx.get(name)`**；`ctx.<名>` 只给 `inject` 里写了的服务。
- **插件只有一圈**：跟 pol 发布的和别人发布的，写法一样，跑法一样；不按来路给不同的 `ctx`（zumind 0131）。
- **应用插件进隔间，服务守门**（zumind 0132）：给应用用的成员列在 `appSurface`；服务不交出 Context，也不交出钥匙；授权只认 `grantOf` 取到的这一行的 `intercept`。
- **配置是 JSON 对象**：装载器不求值表达式（`vendor/cordis-loader` 的 V2）；照不照 dsh 收 `!!js`，待负责人定（zumind 0131）。
- **只经 profile 启动**：不另写绕过 profile 的启动脚本。
- 新文件写 `.ts`，`strict`。测试放在包的 `test/`。代码里的注释写英文，只写这一处的事实。
- **提交说明用英文写**：整条说明都是英文，界面上的词也译成英文（「设置」写 Settings，「工坊」写 Workshop），不夹中文字和全角标点（负责人 2026-11-22：「commit 我要求用英文写。」）。`npm run check:commits` 查这条分支上还没进 `origin/main` 的提交；已经推上去的不改写。
- **每个包自己管版本**：`apps/*`、`packages/*` 的 `package.json` 各有 `version`，各自升；改了哪个包，就在它的 `CHANGELOG.md` 顶上记一条。**每次改动只升最后一位**（0.3.x 的 x）；中间那一位只在负责人说这次更新很大时才升，agent 不自己判断（负责人 2026-11-18：「非破坏性更新，都是小版本的更新，例如0.3.x,更新x。」「破坏性更新，指的是我认为更新很大，一般都是小版本的。」zumind 0138）。2026-11-18 起全部从 0.1.0 开始，之前的改动算 0.0.x，不补记（负责人 2026-11-18 定）。根目录的 `pol` 不是插件，不带版本。

## Vendor 规矩

`vendor/` 下是钉了上游提交的源码。每个目录的 README 记来源、提交和本地改动（编号 V1、V2……）。换上游提交时：拷源码，重做或撤掉登记的改动，重编，跑 `npm run verify`，改 README 的来源表。

## 改这份说明

一条规矩一个意思，写成能检查的事实。能用脚本卡住的规矩，加进 `scripts/` 并接进 `npm run verify`。
