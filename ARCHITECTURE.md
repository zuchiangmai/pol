# pol 架构

改动 `packages/` 下的任何内容之前，先读本文。本文照 DeepSeek Harness 的架构写（zumind 0130、0131），依据是 deepseek-ai/deepseek-harness 标签 `dsh-v0.2.2-rc.3` 的 `docs/architecture.zh.md` 和 `AGENTS.md`。Cordis 的用法见 `vendor/cordis/README.md`。

## 本地优先

数据权威在本人的设备上；城的主机是同步服务器，帮人保存和转交记录（zumind 0143，负责人 2026-11-13 的方向）。

- 设备读写本机的记录库（`store`）。和主机连上以后，`sync` 用基于范围的集合协调比出差别、补齐（specs/sync.md，zumind 0065）；记录落进本机以后，投影重算，界面跟着更新。
- 设备的必需行激活时不等网络：主机和目录不回答，设备照样启动（`apps/cli/test/offline.test.ts`）。
- 页面本身由 service worker 存在本机（`apps/web/public/sw.js`），断网也能打开。
- 每份设计都要回答「断网时能不能用」：能打开、能看到上次的内容、能写新记录，联网后自动对齐。做不到的（例如城的治理记录要主机排序）写明原因。

## Cordis

Cordis 是 pol 底层的框架：插件向共享的上下文贡献服务、类型化事件和可撤销的副作用。主机和设备各是一棵 Cordis 树。产品的每一部分都是插件，内核也是插件，因此每一部分都可以从配置替换。

不存在需要打补丁的特权内核。扩展 pol 的方式是把插件挂在别的插件旁边。每一项注册都是副作用，插件卸载时撤销。

两棵树之间只有一座桥：Zu 规范定的接口（`zu-recs`、`zu-diff`、`zu-live`、`zu-blob`、`zu-svc`）。主机在 `zu-svc` 列出的每一种服务，在设备上是一个服务 `svc.<名>`；设备的插件照常 `inject` 它。

设备这一头，过桥的请求都从一个出口走：`ctx.link`。设备不靠主机当场回答来画页面，见下面「设备和主机之间」。

## 组合包与 profile

运行中的主机或设备是一棵插件树，由启动时按序叠加的几层组合而成。

**组合包**是配置行及其挂载代码的分发格式。pol 发布四个组合包：`pol-base`（两端共用的行）、`pol-host`（主机内核与城的核心插件）、`pol-device`（设备内核与随附应用）、`pol-dev`（开发用的覆盖）。

**profile** 是有序的组合包列表。随发行版交付 `host`、`device`、`dev` 三个。

各层依次叠在空的配置行列表上：profile 里有序的组合包、城的 patch、本人的 patch。一条 patch 按 id 定位一行，替换它的整份 config，或插入新行。patch 指向不存在的行时，只记一条警告，标出是哪一层。

- 城的 patch 由核心插件「城的服务」写，存在主机自己的配置里（0119、0129）。
- 本人的 patch 由核心插件「服务」写，存在本机（0128、0129）。

核心插件随 pol 发布，和启动器同在 boot 组，有六个：

| 插件 | 包 | 做什么 |
|---|---|---|
| 工坊 | `app-workshop` | 浏览、应用页、安装、已装、切换城；协调者的下架与默认安装（0123）。读 `app/*`，不发布（0133） |
| 出品 | `app-push` | 本城居民发布应用、发新版本、撤下（0124、0133、0135）。写 `app/listing`、`app/withdrawal`；服务和记录种类从代码读出 |
| 服务 | `app-services` | 本人的 patch：服务表与变量库（0128、0129） |
| 城的服务 | （主机一面） | 城的 patch（0119、0129） |
| 日志 | `app-log` | 本机全部记录：筛、看一条、重新逐条验证、导出成文件、从文件导入（先验再收）；V0.2 的视图，在 `/settings/log` |
| 语言与数据 | `app-hall` | 设置的「语言」（界面语言、待译文本）和「数据」（存了什么、多少，从本城的主机再读一遍）；V0.2 市政厅的这两块，在 `/settings/hall/…`，设置页里各有一行 |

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
| `host-http` | 路由；各插件在上面登记自己的接口。接口拿到请求、`/.well-known/` 后面的路径，和直接连进来的地址（`peer`，前面有代理时是代理）；连接断了，请求的 `signal` 就中止 | `ctx.http` |
| `host-records` | 收、存、查记录；每人一个 SQLite（0098），旁边一个全城目录（`catalog.sqlite`），见下面「主机的存储」 | `ctx.records` |
| `host-sync` | `zu-diff` 与 `zu-live` | `ctx.sync` |
| `host-blobs` | 文件 | `ctx.blobs` |
| `host-did` | 解析 DID | `ctx.did` |
| `host-auth` | 请求认证与通行证 | `ctx.auth` |
| `host-cities` | 城的钥匙、居民、协调者、城的名字，都从记录算；运营者在配置里写的名字和第一位协调者，由城签成记录（0141） | `ctx.cities` |
| `host` 的 `SvcRegistry` | 服务注册表；每座城一份 | `ctx.svc` |

### 设备

| 包 | 职责 | `ctx` 键 |
|---|---|---|
| `device-keys` | 身份与签名；只有它签名 | `ctx.keys` |
| `device-link` | 到本城主机的唯一出口：限时、重试、给失败分类、知道现在通不通 | `ctx.link` |
| `device-store` | 本机记录库：读和写都先落在本机，记录到达时核对一次 | `ctx.store` |
| `device-sync` | 和主机对齐：读全、比差别、听提醒、把本机写的送出去 | `ctx.sync` |
| `device-files` | 应用的文件（图片、声音等）：先存本机，再送本城；按 CID 读，本机没有就向主机取 | `ctx.files` |
| `device` 的 `HostLink` | 连主机，把城的服务登记进服务表；替本人给每次调用签认证声明 | `ctx.host` |
| `device-data` | 给应用的读写面，按调用的应用判 | `ctx.data` |
| `device` 的 `ServiceTable` | 服务表 | `ctx.services` |
| `device` 的 `VariableStore` | 变量库 | `ctx.env` |
| `device-apps` | 名册：默认装加本人装卸 | `ctx.apps` |
| `client-slots` | 插槽注册表与渲染器 | `ctx.slots` |
| `device` 的 `CityService` | 应用看城的唯一窗口：在哪座城、本人的职务、谁任什么职 | `ctx.city` |
| `device` 的 `ClockService` | 时间；隔间里没有时钟 | `ctx.clock` |
| `device` 的 `RandomService` | 随机字节；隔间里没有 `crypto` | `ctx.random` |
| `device` 的 `NearService` | 同网：附近开着同一页的设备经本城主机互相看见，名片由本人签、逐张验过才列出；东西经 iroh 端到端加密地递（wasm 在 `apps/web/public/near/`，第一次打开时才载入）。不在必需名单里；应用要行的 `intercept.near.topics` | `ctx.near` |

`zu`（协议核心）是库，没有 `ctx` 键。

主机和设备的必需名单里各有一行叫 `sync`，是两个不同的服务，各在自己的树上。`ctx.sync` 的类型只声明设备的那一个：主机的那个没有成员，主机上也没有人取它。

### 主机的存储

一个人的记录和正文在这个人自己的 SQLite 里（`actors/<前缀>/<DID>/store.sqlite`，0098），问一个人的事（`by` 给了）只开这一个文件。

跨人的问题由全城目录回答（`packages/host/src/catalog.ts`，`<数据目录>/catalog.sqlite`）：每条记录头的一份副本，带跨人要用的几列（写给哪座城、类型、类型的类、键、`at`）。下面每一种问法在目录里都是一个索引上连续的一段，顺序就是查询回答和 Negentropy 的顺序（`at`，再 CID）：城加类型、城加类（`ev/*`）、类型、类、类型加键。类单独成一列，`ev/*` 才是一段，而不是把 `ev/event`、`ev/join`……几段合起来（Willow 的 AreaScopeIndex 的看法，Amparore 2026）。

| 问的 | 怎么答 |
|---|---|
| 带 `all`、不给 `by` 的查询 | 目录里一段，从游标往后读；正文到这一页记录的主人的文件里取 |
| 不给 `by` 的比差别 | 目录里一段的（`at`，编号） |
| 按 CID 找一条（`prev`、`rasl`、收正文） | 目录的一次查找 |
| 谁的文件要开（城的治理链、邀请、引用某个文件的人、某份正文的主人） | 目录给出这几个人，只开他们的 |

目录是从各人的文件推出来的：新建、格式换了、或者主机上次没有正常关（目录没标「关好」），启动时从各人的文件重新填一遍。请求的路上不再逐个打开全城每个人的文件。

城的治理链、邀请和由它们算出的居民与职务（`ctx.cities`）算一次留着，直到目录说写给这座城的 `city/role`、`city/invite` 记录或它们的正文又来了（`catalog.version`）。

### 设备和主机之间

设备是本机优先的。页面读的是这台设备存着的记录，主机只是记录和别人交换的地方。主机停着、没有网络，页面照常打开、照常读、照常写。

| 事 | 做法 |
|---|---|
| 读 | `ctx.store.query` 从本机回答。一个集合（照查询的写法：`by`、`to`、`type`）第一次被问到时，向主机读全一次，最多等 `firstReadMs`；之后立刻回答，后面由 `ctx.sync` 保持对齐。连不上不算失败，回答本机有的。 |
| 写 | 签名照 specs/record.md：`prev` 列出这个路径上现有的记录，`at` 大于 `prev` 里的和这把钥匙以前签过的。存本机，页面马上看得到（记录带 `pending`）；再排队送主机。主机当场拒绝，写入失败并带主机的词；连不上，记录留在队里，连上后自己送出。 |
| 对齐 | 第一次用查询读全（`zu-recs`，带 `all`），一次最多读 `maxPages` 页；读不完的集合留着读到的部分，列在 `ctx.sync.status().cut`。以后用 `zu-diff` 比差别，缺的按 CID 取（`rasl`），一批 `fetchLimit` 条，一次比较最多取 `maxPages` 页那么多条；本机一条都没有、缺的又多过 `fetchLimit` 时，才用查询重读。`zu-live` 的事件说有一条新记录到了主机：本机没有，就随机等一会儿（最多 `liveJitterMs`，免得各台设备同一刻去问），再按 CID 只取这一条，主机查一次索引就够，不用每台设备各让主机过一遍整个集合。主机给不出、或者验不了，才比这条记录所在的集合；连不上或主机忙，不取也不比，留给重新连上以后的比较。前面的还没取完、后来的事件又多过 `fetchLimit` 条，就不再一条条取，每个集合比一次。流打开时比一次，断过以后再比一次。没有流时按 `staleMs` 定时比。 |
| 只有主机收下才算数的记录 | 管城记录（`city/role`）和写入时带 `confirmed` 的记录（先到先得的名字）：等主机的回答，连不上就失败，不进队。 |
| 文件 | 见下面「文件」。 |
| 还没做到规范的地方 | 管城记录离线时不留在设备上等，而是直接说要联网（specs/city.md 写的是留着，联网后再签一遍）。只问本城的主机，不按句柄去找一个人自己的主机，也不问第二台主机。 |
| 主机后来不收的记录 | 标成没收下，不再回答任何查询，列在 `ctx.sync.status().refused`。外壳的「日志」把自己的那几条留在列表里，旁边写「没收下」。没有另外的页面（负责人 2026-11-18：这一页不需要设计）。 |
| 页面本身 | 构建版注册服务工作线程（`apps/web/public/sw.js`），把页面和它的全部文件存在设备上；它不碰 `/.well-known/`。 |

一次失败有两个名字。**词**说原因，用的是规范里交付和服务调用的词，加上出口自己的三个（`offline`、`timeout`、`broken`）。**下一步**说接下来谁做什么，只有五种，软件和人只需要认得下一步：

| 下一步 | 词 | 内核做什么 | 人看到什么 |
|---|---|---|---|
| 等一下 `wait` | `busy`、`offline`、`timeout` | 自己重试；有本机的内容就先用 | 短的中断看不见；长了，城名旁边一个词「离线」 |
| 再看一眼 `again` | `stale` | 重新读，再做一次 | 请再试一次 |
| 要你做 `you` | `full`、`big`、`auth` | 停下等本人 | 一句话 |
| 不行 `no` | `deny`、`bad`、`none`，以及不认识的词 | 不重试 | 直接说 |
| 坏了 `bug` | `broken` | 只停这一处，详情进日志 | 这里出了问题 |

回答里带词的（DRISL 的 map，有 `err`），是主机说的。不带词的回答（主机的纯文本，或者主机前面的代理），按状态码归类：5xx 一律是「等一下」。每个主机都有的接口（`zu-recs`、`zu-diff`、`zu-live`）回 404，意思是还没准备好，也归「等一下」。

错误对象的 `message` 是给人看的句子，`detail` 是给修的人看的原文。页面只显示 `message`。

连接有三个状态，属于 `ctx.link`：通（`up`）、重试中（`retrying`，人看不见）、不通（`down`）。不通以后，请求立刻失败，后台的同步停下，只有一个探测在问主机；主机回来时一切自己接着走。这样主机恢复的那一刻，不会被所有插件同时问到。

### 文件

`ctx.files`（`packages/device/src/files.ts`）给应用存记录要指向的文件，照 specs/blob.md 和 retrieval.md。

| 事 | 做法 |
|---|---|
| 存 | `put(bytes, type)` 把字节存进本机（浏览器里是 IndexedDB `pol-files`，别处在内存；换存法挂 `files/db` 能力事件），不等网络，回 `{ cid, size, type, ref }`。应用把 `ref`（文件引用，`$type: "blob"`）写进记录的内容。 |
| 送 | 文件在本机排队，按存的先后 `PUT /.well-known/zu-blob/<cid>`。主机只收有记录引用的文件：回 403 的，等本人的一条记录送到主机（`store/changed`）再送，最晚 `recheckMs` 后再试；连不上就等连接回来。关了页面，下次打开接着送。主机回 413 等，标成没收下，`retry(cid)` 再送。 |
| 读 | `read(cid)` 先读本机；没有就按 CID 向主机取（`rasl`，不带凭据），算 CID 核对，存下以后断网也能读。取不到回 `undefined`。 |
| 状态 | `state(cid)`：`pending`（在本机，主机还没有）、`sent`、`refused`、`absent`（本机没有）。`watch(changed)` 在状态变了时说。视图照记录的 `pending` 一样标「未送出」。 |
| 授权 | 行的 `intercept.files.write`：能存的媒体类型，如 `image/png`、`image/*`。读不要授权：主机对知道 CID 的任何人都给。拒绝在 `put` 里判，抛 `FileError`（`deny`、`big`、`bad`）。单个文件最大 `maxBytes`（默认 50 MB，和 V0.2 的附件一样）。 |
| 显示 | 只给内核：`show(cid, type)` 给 `<img>`、`<audio>` 一个地址，用本机的字节做 object URL（本机没有先向主机取），带记录里写的媒体类型；同一个文件共用一个，最后一个 `release` 时收回。 |

主机一面不用改：上传不认证，记录的签名说是谁的文件，CID 定住字节（specs/blob.md「Uploading」）。还没做的：大文件分段、断点续传；本机的文件不清理，也不算额度；图片缩小（要 DOM，归视图）。

### 页面怎样说这件事

平时页面上没有一个关于网络的字。要说的时候只在三个地方说，都由外壳画（`apps/web/src/city-status.ts`），应用不用管：

| 地方 | 说什么 | 从哪里来 |
|---|---|---|
| 城名旁边（桌面的城名、每页顶栏右边城的标记） | 「离线」：到不了本城。「送出 2」：有记录在路上，超过一秒半才说。别的时候什么都没有 | `ctx.sync.status()` 的 `link`、`pending` |
| 点城名打开的本城面板 | 三行：这台设备（全部都在 / 正在取）、上次对齐、待送出 | `first`、`syncedAt`、`pending` |
| 顶栏下面一行 | 「截至 今天 21:24」：离线时，页面上的内容是那时的。「正在取 · 3 / 7」：一个集合第一次读，读到了几个 | `syncedAt`、`first` |

一条记录自己的状态写在那一条旁边，由列出它的页面写：写在本机、本城还没收下的（`pending`），离线时是「未送出」，在线时是「送出中」；送到了就不说话。两个词都在页面里，由 `<html>` 上的 `data-link` 决定显示哪个（样式类 `unsent`；工具包的 `ui.unsent(item)`）。

要等主机回答才算数的那一步（`confirmed` 的写入、管城记录），按钮加样式类 `net`（工具包的 `ui.button(..., { net: true })`）：离线时按钮写「… · 要联网」，按不动。按钮只是不让白按；连不上时写入本身照样失败，判定在 `ctx.store` 的写入里。

## 插件的来路

插件只有一圈（0131）。跟 pol 一起发布的和工坊里别人发布的，写法一样，挂在同一棵树上，拿真的 `ctx`，受 `inject` 检查。主机上，别人写的提供者和 pol 自带的一样装进主机进程。

来路只管发布和更新：

- 随 pol 发布的插件跟着 pol 的版本。
- 随附的可选组合包默认关，本人可以开，不能卸。
- 版本和 pol 不兼容时，本人签了风险才装。
- 别人发布的插件跟着发布者升级（0108），有一道闸：新版本要的，本人同意过的盖得住（每一种要签的记录、本机数据、文件类型、城的服务都在里面；`files` 认 `image/*` 这样的通配，和 `ctx.files` 一样；要得一样或更少都算盖得住），名册就自动换上，授权还是本人同意过的那份（`packages/device/src/covers.ts`、`apps.ts` 的 `follow`）。盖不住时装着的那一版照常跑，名册给这个应用记一项 `waiting`，只写多要的那些；不弹框，启动时不问（0142）。工坊在已装页和应用页写出来，本人按「同意并更新」才用新版本要的授权换上。城的默认安装不是本人挑的，跟新版本时照新版本要的给。`waiting` 不存，每次读市场重算。照不照 dsh 钉在确切版本，待负责人定。

装上就是信任。`inject`、插槽的声明、组件只拿 props，都在加载时检查。它们防写错，不防故意作恶。所以本人装之前要看清楚：谁发布的，要哪些服务。

谁进隔间按角色分，不按来路分（0132）。内核（必需名单）和 boot 组拿真的 `ctx`。应用插件一律进自己的 SES 隔间，`apply` 拿到的是门面：

- 页面启动先 `lockdown()`；隔间里没有 `fetch`、`indexedDB`、`document`、`crypto`，也没有时钟。
- 门面只给 `effect`、`on`、`once` 和 `inject` 里写了的服务；服务只露出它列在 `appSurface` 里的成员；返回值不能是 Context 或 CryptoKey。
- `inject` 也可以写成 `{ required: [...], optional: [...] }`：Cordis 只等 `required`；`optional` 里的服务在应用读它时取，设备这时有就是它，没有就是 `undefined`，应用不因此重启。
- 授权写在行的 `intercept` 里，由本人的 patch 写。服务用 `grantOf(this.ctx, 名)` 取调用方这一行的授权，在操作里判；插件自己在 `inject` 里写的不算。

## 工坊应用

工坊里的应用的源码在 `market/<短名>/`，写法见 [market/README.md](market/README.md)。它们不随 pol 启动：`npm run build:market` 把每个应用连同工具包（`packages/app-kit`）打成一段脚本，页面在 `/market/` 提供这些脚本，工坊把它们和居民发布的应用列在一起（制作者写「随 pol」），本人装了才运行。没有人替它们签发布记录：代码和 pol 自己的代码来自同一个页面。城可以按应用 ID 下架其中一个。

一个应用最多三部分，各自发布：

| 部分 | 在哪 | 做什么 | 不能做什么 |
|---|---|---|---|
| 设备面 | 隔间里（`market/`） | 画自己的页面（`app.page`，`/app/<id>/…`），读写记录，存本机数据 | 没有网络、DOM、时钟、钥匙 |
| 记录种类 | 一份 schema（`app-kit` 的 `record`）；几个应用共用的在 `app-kit/src/kinds/` | 应用之间唯一的约定 | 不带代码 |
| 主机面（可空） | 主机上的一个服务提供者（`ctx.svc.provide`） | 要密钥、要出网、要算力、没有设备在线也要做的事 | 不为某一个应用开接口：它是一种服务，别的应用也能用 |

一件事放在哪一面，看它要什么：

| 要的东西 | 放在哪 |
|---|---|
| 只要签名和读记录 | 设备面 |
| 密钥、出网、重算力、定时、收外面的回调 | 主机上的一种服务；应用在 `inject` 里写 `svc.<种类>`，由城决定接哪一家（0083） |
| 设备的硬件（相机、麦克风、附近的设备） | 设备内核的一个服务，成员列在 `appSurface`，授权写在行的 `intercept` |
| 和别的应用配合 | 数据走记录，界面走插槽，行为走服务 |

职权在读的地方判：谁都能签任何种类的记录，所以应用只认在任的人签的（`ctx.city.now().holders`），主办只认活动记录的签名人。隐藏按钮不算拦住。

### 能力的先后顺序

每一步解开一批应用里「界面画好、在等」的地方（代码里是 `ui.needs(…)`）。排序看两点：解开多少应用，别的步骤依赖不依赖它。

| 序 | 能力 | 落在哪 | 解开 |
|---|---|---|---|
| 0 | 应用自己的页面和桌面图标、城、时钟、记录的写与撤、本机数据 | 设备内核（已有） | 20 个应用里只靠记录的功能 |
| 1 | 名字与头像 | 设备内核的一个窗口，读身份的资料记录 | 所有应用：现在人显示成 DID 的末尾 |
| 2 | 文件与图片 | 主机的 `blobs` 已有；设备的 `ctx.files` 已有（存、送、读、内核的 `show`）；界面还没有按 CID 显示的图片部件 | 档案馆、广场、园地、播客、录制、活动封面 |
| 3 | 应用给应用留插槽 | 插槽注册表：应用声明自己页面里的位置 | 现场、黑客松、录制、回声进到活动页里 |
| 4 | 记录的实时订阅 | 已有：`ctx.store.watch`，由 `ctx.sync` 听主机的 `zu-live`，按 CID 取新记录；应用的页面在记录变化时自己重读 | 现场、布告栏、活动签到 |
| 5 | AI、转写、取链接卡片 | 主机上三种服务的提供者；录音是设备内核的服务 | 助手、现场的全场观点、档案馆整理、录制 |
| 6 | 网站托管 | 个人页已有（garden，`/@名字`，由页面读记录画出）；还缺主机直接出网页（不跑脚本也能看、能被搜到）和播客的订阅地址 | 园地、播客 |
| 7 | 外部平台 | 主机上的提供者（Social Layer、传播追踪） | Social Layer、回声 |
| 8 | 相机扫码、设备直连 | 设备内核的服务；在地传输的主机一面已有（`packages/host` 的 `near` 一行：谁看得见谁、握手的信箱、iroh 中继的放行，名片由主机验签；部署里另起 iroh 中继 `pol-iroh-relay`） | 友人、健康服务台、护照、在地传输 |
| 9 | 检测室 | 主机上的服务；应用进健康组（`isolate`） | 健康、健康服务台 |
| 10 | 化名 | 签名服务按应用加标签派生钥匙 | 现场的匿名想法 |

### 城的服务

能力 5 到 7 落在主机上：六种服务，各是 `pol-host` 里的一行（`packages/host/src/plugins/`），默认关，城的 patch 打开哪一行，就加载哪一种（`{ op: "disabled", id: "ai", disabled: false }`）。每一种都经 `zu-svc` 列出、调用，只为配置里的 `who` 列出；协调者另外总能看到要钥匙的服务，去读它的 `state`。应用怎么调，见 `packages/host/SERVICES.md`。

| 服务 | 谁能调 | 请求 | 回答 | 配置字段 |
|---|---|---|---|---|
| `ai` | 居民（`who`）；`state` 只给协调者 | `chat { messages: [{ role, content, tool_calls?, tool_call_id? }], json?, max?, think?, tools? }` | `{ text, calls?, model, tokens, cut }` | `base`、`model`（默认 DeepSeek、`deepseek-flash`，同 V0.2）、`keyEnv`（`DEEPSEEK_API_KEY`）、`who`、`perDay`（30）、`cityPerDay`（200）、`maxTokens`、`defaultTokens`、`maxChars`（80000）、`maxMessages`（60）、`running`（4）、`timeoutMs` |
| `stt` | 居民；`get` 只给开始这件活的人 | `start { ref?: CID \| audio?: bytes, mime?, lang? }`；`get { job }` | `{ job }`；`{ done, failed?, text?, tokens?: [{ text, start, end, speaker? }] }`（毫秒） | `base`、`model`（Soniox、`stt-async-v5`）、`keyEnv`（`SONIOX_API_KEY`）、`who`、`langs`（zh、en）、`perDay`（40）、`cityPerDay`（200）、`running`（4）、`maxBytes`、`waitMs`、`pollMs`、`keepMs` |
| `link` | 居民 | `card { url }` | `{ url, kind, title, desc, site, image }` | `who`、`perMinute`（30）、`running`（6）、`maxBytes`（512 KB）、`timeoutMs`（15 秒）、`cacheMs`（10 分钟） |
| `geo` | 任何人 | `find { q, lang? }` | `{ items: [{ label, place }] }` | `base`（Photon）、`who`、`perMinute`（60）、`anonymousPerMinute`（600）、`limit`（6）、`timeoutMs`、`cacheMs` |
| `feed` | 任何人；订阅地址公开 | `url { show: "<did>~<slug>" }`；`GET /.well-known/pol-feed/<did>~<slug>.xml` | `{ path, url }`；RSS 2.0 | `origin`、`language`（zh-cn）、`maxEpisodes`（500） |
| `sola` | `state`、`pull`：居民；`code`、`login`、`logout`：协调者；`push`、`cancel`：协调者和策展人 | `code { email }`、`login { email, code }`、`push { group, event: { title, start, end?, about?, tz?, kind?, url?, venue?, image? }, id? }`、`cancel { id }`、`pull { group, from?, to? }` | `state`：`{ on, broken, account? }`；`login`：`{ account }`；`push`：`{ id, url, status }`；`pull`：`{ events }` | `base`、`web`、`who`、`timeoutMs`、`auto`（自动收入，默认关）、`pullMs`（10 分钟）、`maxNew`（60） |

- **钥匙**：服务商的钥匙从主机的环境变量读，变量名是这一行的 `keyEnv`。配置会被 `pol --dump` 打印，环境变量不会。钥匙不从记录读，不进日志，不出现在回答里。
- **没有钥匙**：服务照样加载，但只列给协调者；`state` 回 `missing`，别的调用回 `busy` 并说没配钥匙。居民的设备上这项服务不出现，「服务」页显示不可用。服务商拒了钥匙（401）记成 `invalid`，没有余额（402）记成 `empty`。
- **用量**：按人按天、按城按天，记在内存里，主机重启就清零，和 V0.2 一样。超了回 `full`；服务商连不上、太忙、出错回 `busy`。
- **Social Layer 的登录**：令牌存在主机的数据目录 `sola/<城>.json`，只有主机能读。
- **Social Layer 的自动收入**（`src/plugins/sola-intake.ts`，V0.2 的 `solaauto.py`）：`auto` 打开时，主机每 `pullMs` 一轮，对能审的人交给本城的每个组（最新一条在任的人签的 `sola/auto` 开着、`key` 是本城的 DID，且本城还订着这个组），读 Social Layer 的公开列表（不用钥匙），以城的钥匙签 `ev/event`（城写给城，键 `sola-<那边的编号>`），那边改了、取消了跟着改，每轮的结果签进 `sola/host`。这是主机替城签的第三样，和开放准入、城的名字同类：签的是在任的人定下的事。看到的样子存在 `sola/<城>.intake.json`。授权失效时不再签，收进来的那几场也不再进日历（`kinds/events.ts` 的 `takenInNow`）。把城的活动送出去仍由能审的人的设备做。
- **设备一面**：见「能力 seam」的「应用怎样调一种服务」。
- **还缺的**：V0.2 的截图（`shot.py`，要无头浏览器）、按链接代取图片、AI 画纪念章（OpenRouter）、钥匙余额的定时探测没有搬过来。

### garden：居民在城里的空间

`packages/garden` 是第一个主机、设备两面都有的插件，照上面的分法做：

| 面 | 行 | 做什么 |
|---|---|---|
| 主机 | `@pol/garden/host` | 居民签一条 `garden/name`（键是名字）取名，主机在 `records/check` 里判：名字合法、签的人是居民、没被别人占；一人一个，撤掉记录就放回。数每个人存了多少记录，超了额度的回「full」：居民按 `quota`（默认 200 MB），非居民按 `guestQuota`（默认 10 MB，zumind 0140）。撤回照收。接口 `/.well-known/pol-garden/name/<名字>`、`…/of/<DID>` |
| 设备 | `@pol/garden/device`（boot 组） | `ctx.garden`：按名字找人、看一个人的空间，应用可调。往 `person.page` 画个人页：这个人签的名片和页面 |
| 应用 | `market/garden`（园地） | 写名片和页面，取名字，看地址和用量 |

页面认 `/@名字`，不登录也能看。名字由主机按记录到达的先后定，名字表是主机自己的话，和句柄表一样；配了 `domain` 就同时发成句柄 `<名字>.<domain>`。文件（`blobs/`）全主机按 CID 只存一份，还没算进每个人的用量。

## 记录

Zu 记录是唯一的真相。

**界面可见即已记录。** 界面上的每一个状态都能从记录重建。新的持久状态要一种新的记录种类。不另开存储。记录先记在本机；「已送到本城」是另一件事，没送到时界面标出来。

**投影。** 投影服务把记录折叠成视图。应用就是视图（0024）：它读记录，算出自己的状态。

本机的配置和变量不是记录：本人的 patch 和变量库只存在本机（0121）。

## 事件

事件在三个域里提供扩展点。

- **记录事件**：一条记录到了。持久，重启后能从记录重放。
- **运行事件**：进行中的工作，例如服务的来源换了、一个流开始了。
- **能力事件**：给一个 seam 挂策略和适配器，不必互相引用代码。

设备上外壳听的运行事件：`sync/status`、`link/state`（城名旁边的词）、`apps/changed`（应用名册变了：装了、卸了，或者一个应用换了名字或图；桌面重画磁贴）。

拦截用能力事件。拒绝在做这件事的那个操作里判，不靠监听器的顺序。

## 能力 seam

一个 seam 是一项可替换的能力，有三种角色：声明接口的定义、实现它的提供者、使用它的使用者。一个包可以兼任几种角色，但只有一种角色不算 seam。加一项能力，三种角色一起设计。

服务（svc）是 pol 的主要 seam：Zu 的服务说明是定义；主机上 `ctx.svc.provide` 的插件、设备上 `ctx.services.offer` 的来源是提供者；应用是使用者。插件只说要哪一种服务，不点名哪一家（0083、0120）。

### 应用怎样调一种服务

设备的服务表（`ctx.services`，`packages/device/src/services.ts`）为每种服务从本人选的来源提供 `svc.<名>`。城的来源由 `HostLink`（`host-link.ts`）登记：它读 `zu-svc` 的列表，城列出哪种，就为哪种提供一个来源。

| 事 | 做法 |
|---|---|
| 要 | `inject` 里写 `svc.<名>`：城没有这项服务时应用不启动，工坊在安装前写「本城未加载…」。可有可无的写进 `optional`，应用读 `ctx["svc.<名>"]`，`undefined` 就是现在没有，按钮不画或画成「本城尚未启用」；工坊从代码读出 `optional`，城没有这项服务也让装，服务一栏写「可选服务」 |
| 调 | `ctx["svc.<名>"].call(调用名, 输入)`，回答是 map。服务表提供的桥只有 `call` 列在 `appSurface`，隔间里的应用看不到来源、说明和别的 |
| 授权 | 只有 `inject`，不另写行的 `intercept`：门面只给 `inject` 里写了的服务，工坊在安装前列出应用要的 `svc.<名>`。一种服务里没有更细的分别要本人点头（不像签名分记录种类），谁能调哪一个调用，由城的主机按声明判 |
| 谁在问 | 本人已知时，`HostLink` 读列表和每一次调用都带认证声明（specs/auth.md）：内核的 `ctx.keys.authorize` 以本人的钥匙签，不弹框（0142），不进签名日志，应用拿不到。规范规定一份声明只用于一次请求，主机记着用过的 nonce，所以每次调用都签一份新的，不缓存。本人还没登录时不带声明：只给居民的服务不列出，已列出的回 401 |
| 列表什么时候读 | 设备启动时（不等它）、本人登录或换人时、`ctx.link` 回到「通」时、一次调用回 `none` 时 |
| 失败 | 拒绝的是 `ServiceError`（`ctx.link` 的 `LinkError` 的子类）：`word`（同 `err`）是主机给的词，或设备自己的：`offline`、`timeout`、`auth`（401：要先登录）；`step` 是下一步，`message` 是给人看的句子。连接已经「不通」时立刻失败，不发请求。重试由应用自己决定，内核不替服务调用重试 |

## 插槽与界面

- 插槽：组件登记时声明的子插槽，就是它能渲染的插槽；声明即授权。
- 组件拿不到 `ctx`，只拿 props。
- 应用之间不互相引用代码：行为走服务，界面走插槽，数据走记录。
- 别人发布的插件照同样的规矩登记组件（0131）。
- 图不由应用画：页面的 sprite 里有线条图标（`apps/web/src/icons.ts`，名字以 `a-`、`i-` 开头）和 V0.2 的 24 张图（`art.ts`，以 `p-` 开头），视图只能用 `icon` 标签按名字取。应用清单的 `icon` 写 `p-…` 时，桌面磁贴、工坊、应用页的顶栏都用这张图和它在 V0.2 的底色、字色；写 `a-…` 时用七种颜色之一。出品和工坊是 V0.2「工坊」的两半，用它那一块（柱廊，陶土色）。
- 设备页面是单页应用，地址是路径（`/push`、`/workshop/app/<ID>`、`/app/<ID>/…`、`/@名字`），用 History API 换页，不重新加载、不重新启动设备的树；主机对所有路径回 `index.html`，`/.well-known/`、`/directory/` 留给主机和目录。应用画的同源链接由外壳接住换页。旧的 `#/…` 地址转成同名路径（`apps/web/src/routes.ts`）。换页时标签页标题换成「页面名 · 城名」，焦点移到页面，读屏软件念出页面名；后退回到原来的滚动位置。

### React 层

设备的界面照 DeepSeek Harness 画（zumind 0144）：`packages/ui`，服务 `ctx.ui`。不自己写的三样直接用 dsh 的包，版本钉死（0.1.7-rc.1，V0.2 线上跑的那一版）：

| dsh 的包 | 是什么 |
|---|---|
| `@deepseek-ai/dsh-client-ui-slots` | 插槽注册表，不依赖 React 的纯核心。声明即认领；条目卸了，它声明的子插槽和放进来的东西一起撤 |
| `@deepseek-ai/dsh-client-ui-renderer` | 把插槽接到 React 上。全程序只有这一处把 `ctx` 和 React 连起来 |
| `@deepseek-ai/dsh-client-store` | 放在 React 之外的状态存储（Zustand 加 Immer），只给「取快照」和「订阅」 |

它们要的 Cordis 给的是 pol 自己收的那一份（`packages/ui/src/dsh.ts`）。dsh 的基础部件和停靠布局还没有接。

规矩照 dsh：

- 组件是普通的 React 组件，只拿 props，不自己接订阅。
- 数据从内核来，是一个「源」：只有取快照、订阅两个函数。登记时写在 `inject().hooks` 里，渲染器把它变成组件的钩子。
- 状态存储只放界面自己的状态（在哪一页、写了一半的字）。记录不放进去：记录在本机记录库里。
- 根（`root`）声明子插槽：`city.app`（按应用分派）、`city.overlay`（叠在上面的一列）。

一页一页换。dsh 的插槽注册表也叫 `slots`，和 pol 原来的重名，所以它活在自己的上下文里（`ctx.isolate("slots")`）；pol 原来的插槽、手写的页面和重画的应用界面照旧，逐个搬过来。这一层的行现在由页面自己加（`apps/web/src/main.ts`），还没有进设备的组合包。

**随 pol 来的视图。** 一个应用仍然分两半：逻辑在隔间里（0132 不变），视图是受信的代码，随 pol 发布，在页面里用 React 画。

| 半 | 在哪 | 做什么 |
|---|---|---|
| 逻辑 | `market/<短名>/` | 读写记录，把视图要读的、要做的拼成一个 `api`，用 `ctx.slots.show(视图名, api)` 交出来。读的函数当场回答，从已经读好的内存里取；`watch` 说什么时候变了 |
| 约定 | `packages/app-kit/src/views/` | `api` 的类型。两半只靠它 |
| 视图 | `packages/ui/src/views/` | V0.2 的视图，原样搬来。拿不到 `ctx`，只拿 `api` 和外壳给的几样（`src/v02/os.ts`：名字、换页、说一句话） |

V0.2 的视图要的东西在 `packages/ui/src/v02/`：它的底样式（收在 `.v02` 这个盒子里，页面别处的样式进不来）、`useTick`、日期的写法、返回键。pol 只加一处：还没送到本城的记录，在它自己上面写「未送出」或「送出中」（`unsent.tsx`）。

别人发布的应用不变：交数据树，由 `view.ts` 画。页面不画视图的地方（测试设备），应用自己的 `app.page` 照旧。

现在搬过来的视图：布告栏。

## 新行为的归属位置

| 目标 | 机制 |
|---|---|
| 加一个应用 | 新建 `market/<短名>/`，清单写在 `package.json` 的 `pol` 字段，照 market/README.md 写。设备一面必有，主机一面可空，是一种服务的提供者。 |
| 加一种服务的提供者 | 主机上 `ctx.svc.provide`；设备上 `ctx.services.offer` |
| 加一种持久状态 | 加一种记录种类，再加一个投影 |
| 把一个应用的 V0.2 视图搬过来 | 约定写在 `app-kit/src/views/`；逻辑在应用里 `ctx.slots.show`；视图放进 `packages/ui/src/views/` 并登记在它的 `index.ts` |
| 画外壳或核心插件的一页 | React 组件，登记进 dsh 的插槽，数据走源（`packages/ui`）。不再手写 DOM |
| 往别的应用的页面里放东西 | 登记插槽 |
| 装一个别人发布的插件 | 工坊把它的组合包加进本人的 profile |
| 管插件和配置的应用（工坊、出品、服务、城的服务） | 和启动器同在 boot 组 |
| 发布、更新、撤下一个应用 | 出品写 `app/listing`、`app/withdrawal`；工坊只读 |
| 加一项设置 | 插件自带设置卡；值写回自己那一行的 config |
| 加流的一步 | 一步就是一个服务调用 |
| 城的开关和上限 | 写进城的 patch |
| 只对一座城生效 | 放进这座城的组行，带 `isolate` |
| 拦截写入或调用 | 挂能力事件；拒绝在执行的操作里判 |
| 换一种到主机的走法（别的传输、测试里的假网络） | 挂 `link/fetch` 能力事件 |
| 换一种存本机记录的办法 | 挂 `store/db` 能力事件 |
| 只有主机收下才算数的记录 | 写入时带 `confirmed` |
| 让页面跟着记录变 | `ctx.store.watch`；`app-kit` 的页面已经这样做 |

## 现状

| 部分 | 状态 |
|---|---|
| React 层（`packages/ui`，zumind 0144） | 已有：dsh 的插槽注册表、渲染器、存储接在 pol 的 Cordis 上；`lockdown()` 之后 React 19 能跑，开发版和构建版都在浏览器里试过。搬过来的视图只有布告栏。外壳的页面、核心插件、其余 19 个应用还是原来的写法；多语言、dsh 的基础部件和停靠布局没有接；这一层的行还没进组合包 |
| 工坊应用（`market/`、`packages/app-kit`） | 已有：应用自己的页面（`app.page`）和桌面图标、`ctx.city`、`ctx.clock`、`ctx.random`、`ctx.store.remove`、工具包、打包与隔间检查（`npm run check:market`）、工坊直接列出随 pol 来的应用。20 个应用各 0.1.0，只做了靠记录的功能；在等的能力见「能力的先后顺序」 |
| `vendor/cordis`（核心） | 已有 |
| 设备的服务表、变量库、连主机 | 已有（`packages/device`） |
| 设备的出口、本机记录库、同步（`ctx.link`、`ctx.store`、`ctx.sync`） | 已有：本机优先，记录存 IndexedDB；文件由 `ctx.files` 另外排队上传（「文件」）；一台设备只和一台主机对齐 |
| 主机的服务注册表 | 已有（`packages/host` 的 `SvcRegistry`） |
| 城的服务（ai、stt、link、geo、feed、sola） | 已有主机一面（`packages/host/src/plugins/`，「城的服务」）；默认关，由城的 patch 打开。设备一面已有：隔间里的应用经 `svc.<名>` 调，调用带本人的认证声明（「应用怎样调一种服务」）。工坊从代码读出 `optional` 里的服务，城没有时照样让装 |
| 装载器、启动器、组合包、profile | 已有（`vendor/cordis-loader`，V1–V3；`packages/boot`；`packages/bundle-*`；`apps/cli`）；主机、设备两个 profile 都经它启动 |
| 应用插件的隔间与门面（0132） | 已有（`@pol/boot/sandbox`）；设备页面启动时先 `hardenPage()`。别人发布的插件包要等工坊才进隔间 |
| 签名服务与按行授权（0132） | 已有（`KeyService`、`grantOf`、`ConfirmService`）；只有 `cap/grant` 每次要本人确认；`city/role`、`app/listing`、`app/withdrawal` 不弹确认框，后果重的几步由应用在页面里多问一次（0142）；确认框的标题和条目按记录种类登记（`ctx.keys.describe`，只有启动组的插件能登记，0137），从正在签的记录和内容读出，调用方不能给；没登记的种类显示内核的固定句；底下仍写明是哪个插件、哪种记录 |
| 主机按插件拆开、`ctx.http` | 已有（第 3 步）：`http`、`did`、`auth`、`records`、`sync`、`blobs`、`cities`、`svc` 各是一行，各自把接口挂到 `ctx.http`；城的治理链在 `records/check` 能力事件上判。`cities` 行的配置里，`name` 是运营者给城起的名字：和城上一次签的不一样时，城签一条 `pol/city` 记录（键 `card`，内容 `{ name }`，签给自己），所以起名和改名都在城自己的记录里，有时间，跟着城的记录走；配置里不写名字时，已签的名字照旧。`pol-city` 回 `{ did, name }`，名字取自这条记录，页面先照它显示，设备起来以后再读记录、核对城的签名，以记录为准，`appoint` 是城要任命为协调者的人，每人一次（0141）；`ctx.cities.put(类型, 键, 内容)` 以城签一条写给城的非治理记录（替换这个路径上城以前签的），给主机替城做的活用（Social Layer 的自动收入） |
| 设备启动、`ctx.data`、`ctx.apps`、投影 | 设备启动已有：页面先 `hardenPage()`，再用模块表起 `device` profile；`ctx.data`（按空间加密，健康组 `isolate`）、`ctx.slots` 与安全渲染器、`ctx.confirm`（顶层对话框）已有。`ctx.apps`（名册）和投影未做：要等工坊 |
| 第一个应用 | 已有：「服务」（`packages/app-services`），经插槽画在设置页 |
| 工坊与出品 | 已有：工坊（`packages/app-workshop`，`workshop.page`）只读；出品（`packages/app-push`，`push.page`，桌面上的图标）发布、发新版本、撤下 |
| 检查脚本 | 已有：`scripts/check-entrypoints.ts`（只经 profile 启动），接进 `npm run verify` |
| 目录照 dsh：`apps/` 只放载体 | 已有：`apps/cli`、`apps/web` |
| 包按组分目录 | 包数超过 12 个时再做（第 7 步） |
