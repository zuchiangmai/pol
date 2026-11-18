# pol 架构

改动 `packages/` 下的任何内容之前，先读本文。本文照 DeepSeek Harness 的架构写（zumind 0130、0131），依据是 deepseek-ai/deepseek-harness 标签 `dsh-v0.2.2-rc.3` 的 `docs/architecture.zh.md` 和 `AGENTS.md`。Cordis 的用法见 `vendor/cordis/README.md`。

## Cordis

Cordis 是 pol 底层的框架：插件向共享的上下文贡献服务、类型化事件和可撤销的副作用。主机和设备各是一棵 Cordis 树。产品的每一部分都是插件，内核也是插件，因此每一部分都可以从配置替换。

不存在需要打补丁的特权内核。扩展 pol 的方式是把插件挂在别的插件旁边。每一项注册都是副作用，插件卸载时撤销。

两棵树之间只有一座桥：Zu 规范定的接口（`zu-recs`、`zu-diff`、`zu-live`、`zu-blob`、`zu-svc`）。主机在 `zu-svc` 列出的每一种服务，在设备上是一个服务 `svc.<名>`；设备的插件照常 `inject` 它。

## 组合包与 profile

运行中的主机或设备是一棵插件树，由启动时按序叠加的几层组合而成。

**组合包**是配置行及其挂载代码的分发格式。pol 发布四个组合包：`pol-base`（两端共用的行）、`pol-host`（主机内核与城的核心插件）、`pol-device`（设备内核与随附应用）、`pol-dev`（开发用的覆盖）。

**profile** 是有序的组合包列表。随发行版交付 `host`、`device`、`dev` 三个。

各层依次叠在空的配置行列表上：profile 里有序的组合包、城的 patch、本人的 patch。一条 patch 按 id 定位一行，替换它的整份 config，或插入新行。patch 指向不存在的行时，只记一条警告，标出是哪一层。

- 城的 patch 由核心插件「城的服务」写，存在主机自己的配置里（0119、0129）。
- 本人的 patch 由核心插件「服务」写，存在本机（0128、0129）。

核心插件随 pol 发布，和启动器同在 boot 组，有四个：

| 插件 | 包 | 做什么 |
|---|---|---|
| 工坊 | `app-workshop` | 浏览、应用页、安装、已装、切换城；协调者的下架与默认安装（0123）。读 `app/*`，不发布（0133） |
| 出品 | `app-push` | 本城居民发布应用、发新版本、撤下（0124、0133、0135）。写 `app/listing`、`app/withdrawal`；服务和记录种类从代码读出 |
| 服务 | `app-services` | 本人的 patch：服务表与变量库（0128、0129） |
| 城的服务 | （主机一面） | 城的 patch（0119、0129） |

工坊和出品不互相引用代码，只经 `app/*` 记录相连：出品写，工坊读。
- 开关只改本层里同 id 的最后一条；下层已经是同一个值时，删掉这一条。
- 配置是 JSON 对象，装载器不求值表达式（`vendor/cordis-loader` 的 V2）。dsh 的 patch 是 YAML，可以写 `!!js`；照不照 dsh 改，待负责人定（0131 未决问题）。

最终配置树可以打印出来，每一行标出来自哪一层。打印和挂载用同一个合并函数。

## 应用启动

主机只经 `pol --profile host` 启动，开发只经 `pol --profile dev` 启动。设备只经设备 profile 启动。不另设绕过 profile 的启动入口。

启动器新建根上下文，挂上装载器，把 profile 叠出的配置行交给它，等装载器稳定，再核对必需名单。名单里有一行启用了却没有激活，启动失败。名单里的行缺了或关了，不影响启动。名单以外的行失败只记警告。

## 内核

内核是两份必需名单，主机一份，设备一份。名单写死在启动器的代码里，不放在 profile 里：哪几行是骨架，由软件定，不由某一层配置定。名单里的插件和别的插件写法一样。

### 主机

| 包 | 职责 | `ctx` 键 |
|---|---|---|
| `host-http` | 路由；各插件在上面登记自己的接口 | `ctx.http` |
| `host-records` | 收、存、查记录；每人一个 SQLite（0098） | `ctx.records` |
| `host-sync` | `zu-diff` 与 `zu-live` | `ctx.sync` |
| `host-blobs` | 文件 | `ctx.blobs` |
| `host-did` | 解析 DID | `ctx.did` |
| `host-auth` | 请求认证与通行证 | `ctx.auth` |
| `host-cities` | 城的钥匙、居民、协调者，从记录算 | `ctx.cities` |
| `host` 的 `SvcRegistry` | 服务注册表；每座城一份 | `ctx.svc` |

### 设备

| 包 | 职责 | `ctx` 键 |
|---|---|---|
| `device-keys` | 身份与签名；只有它签名 | `ctx.keys` |
| `device-store` | 本机记录库 | `ctx.store` |
| `device-sync` | 和主机同步 | `ctx.sync` |
| `device` 的 `HostLink` | 连主机，把城的服务登记进服务表 | `ctx.host` |
| `device-data` | 给应用的读写面，按调用的应用判 | `ctx.data` |
| `device` 的 `ServiceTable` | 服务表 | `ctx.services` |
| `device` 的 `VariableStore` | 变量库 | `ctx.env` |
| `device-apps` | 名册：默认装加本人装卸 | `ctx.apps` |
| `client-slots` | 插槽注册表与渲染器 | `ctx.slots` |

`zu`（协议核心）是库，没有 `ctx` 键。

## 插件的来路

插件只有一圈（0131）。跟 pol 一起发布的和工坊里别人发布的，写法一样，挂在同一棵树上，拿真的 `ctx`，受 `inject` 检查。主机上，别人写的提供者和 pol 自带的一样装进主机进程。

来路只管发布和更新：

- 随 pol 发布的插件跟着 pol 的版本。
- 随附的可选组合包默认关，本人可以开，不能卸。
- 版本和 pol 不兼容时，本人签了风险才装。
- 别人发布的插件怎么升级，见 0108；照不照 dsh 钉在确切版本，待负责人定。

装上就是信任。`inject`、插槽的声明、组件只拿 props，都在加载时检查。它们防写错，不防故意作恶。所以本人装之前要看清楚：谁发布的，要哪些服务。

谁进隔间按角色分，不按来路分（0132）。内核（必需名单）和 boot 组拿真的 `ctx`。应用插件一律进自己的 SES 隔间，`apply` 拿到的是门面：

- 页面启动先 `lockdown()`；隔间里没有 `fetch`、`indexedDB`、`document`、`crypto`，也没有时钟。
- 门面只给 `effect`、`on`、`once` 和 `inject` 里写了的服务；服务只露出它列在 `appSurface` 里的成员；返回值不能是 Context 或 CryptoKey。
- 授权写在行的 `intercept` 里，由本人的 patch 写。服务用 `grantOf(this.ctx, 名)` 取调用方这一行的授权，在操作里判；插件自己在 `inject` 里写的不算。

## 记录

Zu 记录是唯一的真相。

**界面可见即已记录。** 界面上的每一个状态都能从记录重建。新的持久状态要一种新的记录种类。不另开存储。

**投影。** 投影服务把记录折叠成视图。应用就是视图（0024）：它读记录，算出自己的状态。

本机的配置和变量不是记录：本人的 patch 和变量库只存在本机（0121）。

## 事件

事件在三个域里提供扩展点。

- **记录事件**：一条记录到了。持久，重启后能从记录重放。
- **运行事件**：进行中的工作，例如服务的来源换了、一个流开始了。
- **能力事件**：给一个 seam 挂策略和适配器，不必互相引用代码。

拦截用能力事件。拒绝在做这件事的那个操作里判，不靠监听器的顺序。

## 能力 seam

一个 seam 是一项可替换的能力，有三种角色：声明接口的定义、实现它的提供者、使用它的使用者。一个包可以兼任几种角色，但只有一种角色不算 seam。加一项能力，三种角色一起设计。

服务（svc）是 pol 的主要 seam：Zu 的服务说明是定义；主机上 `ctx.svc.provide` 的插件、设备上 `ctx.services.offer` 的来源是提供者；应用是使用者。插件只说要哪一种服务，不点名哪一家（0083、0120）。

## 插槽与界面

- 插槽：组件登记时声明的子插槽，就是它能渲染的插槽；声明即授权。
- 组件拿不到 `ctx`，只拿 props。
- 应用之间不互相引用代码：行为走服务，界面走插槽，数据走记录。
- 别人发布的插件照同样的规矩登记组件（0131）。

## 新行为的归属位置

| 目标 | 机制 |
|---|---|
| 加一个应用 | 新建一个包。清单写在 `package.json` 的 `pol` 字段。设备一面必有，主机一面可空。 |
| 加一种服务的提供者 | 主机上 `ctx.svc.provide`；设备上 `ctx.services.offer` |
| 加一种持久状态 | 加一种记录种类，再加一个投影 |
| 往别的应用的页面里放东西 | 登记插槽 |
| 装一个别人发布的插件 | 工坊把它的组合包加进本人的 profile |
| 管插件和配置的应用（工坊、出品、服务、城的服务） | 和启动器同在 boot 组 |
| 发布、更新、撤下一个应用 | 出品写 `app/listing`、`app/withdrawal`；工坊只读 |
| 加一项设置 | 插件自带设置卡；值写回自己那一行的 config |
| 加流的一步 | 一步就是一个服务调用 |
| 城的开关和上限 | 写进城的 patch |
| 只对一座城生效 | 放进这座城的组行，带 `isolate` |
| 拦截写入或调用 | 挂能力事件；拒绝在执行的操作里判 |

## 现状

| 部分 | 状态 |
|---|---|
| `vendor/cordis`（核心） | 已有 |
| 设备的服务表、变量库、连主机 | 已有（`packages/device`） |
| 主机的服务注册表 | 已有（`packages/host` 的 `SvcRegistry`） |
| 装载器、启动器、组合包、profile | 已有（`vendor/cordis-loader`，V1–V3；`packages/boot`；`packages/bundle-*`；`apps/cli`）；主机、设备两个 profile 都经它启动 |
| 应用插件的隔间与门面（0132） | 已有（`@pol/boot/sandbox`）；设备页面启动时先 `hardenPage()`。别人发布的插件包要等工坊才进隔间 |
| 签名服务与按行授权（0132） | 已有（`KeyService`、`grantOf`、`ConfirmService`）；`cap/grant`、`city/role`、`app/listing`、`app/withdrawal` 每次要本人确认（pol 默认，0110）；确认框的标题和条目按记录种类登记（`ctx.keys.describe`，只有启动组的插件能登记，0137），从正在签的记录和内容读出，调用方不能给；没登记的种类显示内核的固定句；底下仍写明是哪个插件、哪种记录 |
| 主机按插件拆开、`ctx.http` | 已有（第 3 步）：`http`、`did`、`auth`、`records`、`sync`、`blobs`、`cities`、`svc` 各是一行，各自把接口挂到 `ctx.http`；城的治理链在 `records/check` 能力事件上判 |
| 设备启动、`ctx.data`、`ctx.apps`、投影 | 设备启动已有：页面先 `hardenPage()`，再用模块表起 `device` profile；`ctx.data`（按空间加密，健康组 `isolate`）、`ctx.slots` 与安全渲染器、`ctx.confirm`（顶层对话框）已有。`ctx.apps`（名册）和投影未做：要等工坊 |
| 第一个应用 | 已有：「服务」（`packages/app-services`），经插槽画在设置页 |
| 工坊与出品 | 已有：工坊（`packages/app-workshop`，`workshop.page`）只读；出品（`packages/app-push`，`push.page`，桌面上的图标）发布、发新版本、撤下 |
| 检查脚本 | 已有：`scripts/check-entrypoints.ts`（只经 profile 启动），接进 `npm run verify` |
| 目录照 dsh：`apps/` 只放载体 | 已有：`apps/cli`、`apps/web` |
| 包按组分目录 | 包数超过 12 个时再做（第 7 步） |
