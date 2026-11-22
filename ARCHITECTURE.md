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

**组合包**是配置行及其挂载代码的分发格式。pol 发布五个组合包：`pol-base`（两端共用的行）、`pol-host`（主机内核与城的核心插件）、`pol-device`（设备内核与随附应用）、`pol-page`（设备页面的渲染器、语言、外观、布局、城、React 层和外壳的页，叠在 `pol-device` 上）、`pol-dev`（开发用的覆盖）。

**profile** 是有序的组合包列表。随发行版交付 `host`、`device`、`page`、`dev` 四个。`page` 是 `base`、`device`、`page` 三层，设备页面起它；不画页面的地方（命令行、内核的测试）起 `device`。

各层依次叠在空的配置行列表上：profile 里有序的组合包、城的 patch、本人的 patch。一条 patch 按 id 定位一行，替换它的整份 config，或插入新行。patch 指向不存在的行时，只记一条警告，标出是哪一层。

- 城的 patch 由核心插件「城的服务」写，存在主机自己的配置里（0119、0129）。
- 本人的 patch 由核心插件「服务」写，存在本机（0128、0129）。

核心插件随 pol 发布，和启动器同在 boot 组，有六个：

| 插件 | 包 | 做什么 |
|---|---|---|
| 工坊 | `app-workshop` | 浏览、应用页、安装、已装、切换城；协调者的下架与默认安装（0123）。读 `app/*`，不发布（0133）。对象层自己提供模型 `model.workshop`；界面是 `@pol/app-workshop/client`，登记进 `main`（键 `workshop`，地址 `/workshop`、`/workshop/…` 向 `ctx.layout` 登记），大使馆的「本城的应用」登记进 `embassy.apps` |
| 出品 | `app-push` | 本城居民发布应用、发新版本、撤下（0124、0133、0135）。写 `app/listing`、`app/withdrawal`；服务和记录种类从代码读出 |
| 服务 | `app-services` | 本人的 patch：服务表与变量库（0128、0129） |
| 城的服务 | （主机一面） | 城的 patch（0119、0129） |
| 日志 | `app-log` | 本机全部记录：筛、看一条、重新逐条验证、导出成文件、从文件导入（先验再收）；提供模型 `model.log`，页面是它的界面插件（`app-log-ui`），在 `/settings/log` |
| 语言与数据 | `app-hall` | 设置（V0.2 的市政厅）：「城」「语言」（界面语言、待译文本）「数据」（存了什么、多少，从本城的主机再读一遍）「应用」，和留给身份、服务的位置 `hall.section`；对象层交出模型 `model.hall`，界面插件 `app-hall-ui`（`src/client/`）在 `main` 登记 `app-hall`，画 `/settings`、`/settings/hall/…` |

工坊和出品不互相引用代码，只经 `app/*` 记录相连：出品写，工坊读。
- 开关只改本层里同 id 的最后一条；下层已经是同一个值时，删掉这一条。
- 配置是 JSON 对象，装载器不求值表达式（`vendor/cordis-loader` 的 V2）。dsh 的 patch 是 YAML，可以写 `!!js`；照不照 dsh 改，待负责人定（0131 未决问题）。

最终配置树可以打印出来，每一行标出来自哪一层。打印和挂载用同一个合并函数。

## 应用启动

主机只经 `pol --profile host` 启动，开发只经 `pol --profile dev` 启动。设备只经设备的 profile 启动：页面起 `page`（`apps/web`，带它的模块表：`@pol/device` 的 `deviceModules`、`@pol/bundle-page/modules` 的 `pageModules`：`pol-page` 各行的代码在哪，含 `@pol/ui/modules` 的 `uiModules`），不画页面的地方起 `device`。不另设绕过 profile 的启动入口。

启动器新建根上下文，挂上装载器，把 profile 叠出的配置行交给它，等装载器稳定，再核对必需名单。名单里有一行启用了却没有激活，启动失败。名单里的行缺了或关了，不影响启动。名单以外的行失败只记警告。

## 内核

内核是三份必需名单：主机一份，设备一份，设备页面一份（设备的名单加 `ui-renderer`、`locale`、`ui-layout`、`ui-city` 和 React 层 `ui`，照 dsh 必需的界面条目 `requiredClientEntryNames`：渲染器、条目拿的语言、占 `root` 的布局、会话作用域，渲染器没有会话作用域画不出来）。名单写死在启动器的代码里，不放在 profile 里：哪几行是骨架，由软件定，不由某一层配置定。名单里的插件和别的插件写法一样。

### 主机

| 包 | 职责 | `ctx` 键 |
|---|---|---|
| `host-http` | 路由；各插件在上面登记自己的接口。接口拿到请求、`/.well-known/` 后面的路径，和直接连进来的地址（`peer`，前面有代理时是代理）；连接断了，请求的 `signal` 就中止 | `ctx.http` |
| `host-records` | 收、存、查记录；每人一个 SQLite（0098），城也是其中一人（0158），旁边一个全城目录（`catalog.sqlite`），见下面「主机的存储」；挂 `zu-recs` | `ctx.records` |
| `host-sync` | `zu-diff` 与 `zu-live` | `ctx.sync` |
| `host-blobs` | 文件 | `ctx.blobs` |
| `host-did` | 解析 DID | `ctx.did` |
| `host-auth` | 请求认证与通行证 | `ctx.auth` |
| `host-cities` | 城的钥匙、居民、协调者、城的名字，都从记录算；运营者在配置里写的名字和第一位协调者，由城签成记录（0141）；城的 DID 文档里 `pol` 服务的地址和 zu:// 句柄照配置的 `endpoint`、`handle`，每次启动比一次，不一样就以城的轮换钥匙签一条更新，目录连不上不挡启动、加倍间隔再问；`zu-did` 对城的句柄回城的 DID（0157） | `ctx.cities` |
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
| `device` 的 `roster` | 本人对应用的选择跟着人走：把名册里本人选过的（装、卸、停、同意的许可）合成一条封给本人的记录（`me/box`，`sealed.ts`），别的设备收到后照着做（0163） | 无（函数插件，用 `ctx.apps`、`ctx.store`、`ctx.keys`） |
| `device` 的 `RegistrationService` | 目录（PLC）里还有没有这台设备的身份：页面打开、钥匙解开、重新连上主机、主机对本人的一条记录回 `bad` 时问一次目录。没有了就重新注册：did:zu 是创世操作签名后的哈希，签名是确定性的，恢复密钥加这台设备的 Zu 钥匙算出同一条操作（`@pol/zu` 的 `genesisOf`）；设备还留着恢复密钥时自己做（`registering`），没有时等本人给（`unregistered`，`register`）。没注册好之前按住队列（`sync/held`），之前被回 `bad` 的重新排回去。给界面的：`status()`、`source`（同一个状态做成的源，界面插件原样放进 `hooks`）、`register`、`need` | `ctx.registration` |
| `device` 的 `ViewService` | 应用把界面交给页面的门：把模型提供成服务 `model.<名字>`，它的界面插件来画（`show`），或把数据树放进外壳打开的插槽（`register`）。按旧版 pol 打的应用包还写着它原来的名字 `slots`，装载时拒绝，写明它要由发布者重新打包 | `ctx.views` |
| `device` 的 `CityService` | 应用看城的唯一窗口：在哪座城、本人的职务、谁任什么职 | `ctx.city` |
| `device` 的 `ClockService` | 时间；隔间里没有时钟 | `ctx.clock` |
| `device` 的 `RandomService` | 随机字节；隔间里没有 `crypto` | `ctx.random` |
| `device` 的 `NearService` | 同网：附近开着同一页的设备经本城主机互相看见，名片由本人签、逐张验过才列出；东西经 iroh 端到端加密地递（wasm 在 `apps/web/public/near/`，第一次打开时才载入）。不在必需名单里；应用要行的 `intercept.near.topics` | `ctx.near` |
| `device` 的 `PlacesService` | 一个网页里的几座城（zumind 0157）：这个网页记着哪几座城，只记 DID；到 did:zu 目录查每座城的主机（DID 文档里 `pol`、`city` 的服务）和句柄，城搬家就跟过去；本人住的城、页面自己的城不在显示时，各开一组 `link`、`city`、`sync`（组里隔离）在后台同步；记录照头里的 `to` 交给那座城的 `sync`，个人的交给页面自己的城；别的城有人写来新记录，城名旁一个点。应用只能写给它所在的城 | `ctx.places` |

`zu`（协议核心）是库，没有 `ctx` 键。

主机和设备的必需名单里各有一行叫 `sync`，是两个不同的服务，各在自己的树上。`ctx.sync` 的类型只声明设备的那一个：主机的那个没有成员，主机上也没有人取它。

### 主机的存储

一个人的记录和正文在这个人自己的 SQLite 里（`actors/<前缀>/<DID>/store.sqlite`，0098），问一个人的事（`by` 给了）只开这一个文件。城也是一个用户（0158）：城签的是普通的 Zu 记录，收的时候和别人的走同一条路，存在城自己的那一本里，在 `zu-live` 上通知；`by` 写城就是问城，查询和比差别都和问一个人一样。

跨人的问题由全城目录回答（`packages/host/src/catalog.ts`，`<数据目录>/catalog.sqlite`）：每条记录头的一份副本，带跨人要用的几列（写给哪座城、类型、类型的类、键、`at`）。下面每一种问法在目录里都是一个索引上连续的一段，顺序就是查询回答和 Negentropy 的顺序（`at`，再 CID）：城加类型、城加类（`ev/*`）、类型、类、类型加键。类单独成一列，`ev/*` 才是一段，而不是把 `ev/event`、`ev/join`……几段合起来（Willow 的 AreaScopeIndex 的看法，Amparore 2026）。城的公共数据就是目录里写给本城的这些圈（0158）：`to` 是城、`type` 是一种类型或一类，城自己写给自己的也在里面；主机不另存一份，也不给记录编号。

| 问的 | 怎么答 |
|---|---|
| 带 `all`、不给 `by` 的查询（城的公共数据这样读） | 目录里一段，从游标往后读；正文到这一页记录的主人的文件里取 |
| 不带 `all`、不给 `by` 的查询 | 目录给出有这样记录的人，只开他们的文件，每条路径取它现在指着的那一条 |
| 不给 `by` 的比差别 | 目录里一段的（`at`，编号） |
| 按 CID 找一条（`prev`、`rasl`、收正文） | 目录的一次查找 |
| 谁的文件要开（城的治理链、邀请、引用某个文件的人、某份正文的主人） | 目录给出这几个人，只开他们的 |

目录是从各人的文件推出来的：新建、格式换了、或者主机上次没有正常关（目录没标「关好」），启动时从各人的文件重新填一遍。请求的路上不再逐个打开全城每个人的文件。

城的治理链、邀请和由它们算出的居民与职务（`ctx.cities`）算一次留着，直到目录说写给这座城的 `city/role`、`city/invite` 记录或它们的正文又来了（`catalog.version`）。

0148 定的城的日志（`cities/<城的 DID>/log.sqlite` 和 `pol-log`）由 0158 去掉：主机不再写也不再读这个文件，留在盘上的可以删掉。

### 设备和主机之间

设备是本机优先的。页面读的是这台设备存着的记录，主机只是记录和别人交换的地方。主机停着、没有网络，页面照常打开、照常读、照常写。

| 事 | 做法 |
|---|---|
| 读 | `ctx.store.query` 从本机回答。一个集合（照查询的写法：`by`、`to`、`type`）第一次被问到时，向主机读全一次，最多等 `firstReadMs`；之后立刻回答，后面由 `ctx.sync` 保持对齐。连不上不算失败，回答本机有的。 |
| 写 | 签名照 specs/record.md：`prev` 列出这个路径上现有的记录，`at` 大于 `prev` 里的和这把钥匙以前签过的。存本机，页面马上看得到（记录带 `pending`）；再排队送主机。主机当场拒绝，写入失败并带主机的词；连不上，记录留在队里，连上后自己送出。一次签很多条用 `ctx.store.writeAll`：一条条签好（`at` 一条比一条大），一次存下、通知一次，全部入队就返回，不等主机的词；同步照协议一批批送（下面的「送」），再比一次这些记录所在的集合（`zu-diff`），主机还缺的补上。主机事后拒收的列给本人（`sync/refused`）。只有主机说了才算数的（`confirmed`、城的治理记录）和同一路径的两条不能放在一批里。升级重签本人 V0.2 的记录用它（`packages/upgrade`）。 |
| 送 | 队里等着的记录照写下的先后一起送：一次 `POST zu-recs` 带队首的几条，最多 `deliverLimit` 条（默认 100），头和内容合计最多 `deliverBytes` 字节（默认 512 KiB；比这大的一条单独送）。主机照请求里的顺序一条条收，每条回一个词；这一次请求的词一次写入存下（IndexedDB 的一个事务，`ctx.store.settleAll`），通知一次，`sync/status` 也是一次请求说一次。`ok` 出队；主机说 `busy` 的那一条和排在它后面的都留在队里，不管主机对后面几条说了什么（主机可能已经收下，再送一次不改变什么）；别的词把那一条标成没收下，列给本人（`sync/refused`），同一次请求里其余的照常。还在等主机这个词的写入照样拿到它；本人单独写的一条是只有一条的请求，和以前一样马上有回答。整个请求没得到主机的回答时（超时，或者主机前面的代理回 413），一条都不标：请求里不止一条的，下一次带一半，有回答了再加倍，直到 `deliverLimit`；只有一条的，这个失败算它的。比较发现主机缺本机当作已送达的记录（主机的数据退回过旧的一份）时，这些记录一起入队（`ctx.store.queueAll`，通知一次），旧的在前，再一批批送回去：几千条送几十次，页面重画几十次，不按条数。 |
| 按住 | 有插件对 `sync/held` 能力事件答了一个词（`registration.ts`：`unregistered`、`registering`，本人的身份不在目录里），队列就像没有网络那样等着：不送，也没有一条因此被拒；要主机答复才算数的写入不写，抛这个词的句子。按住的一方变了就发 `sync/go`，队列接着走。`ctx.sync.status()` 的 `held` 是这个词 |
| 收 | 一起到的记录当成一批收（`ctx.store.acceptAll`）：查询回答的一页是一批，一次比较里按 CID 取回的一组是一批。逐条核对，同一个签名人的钥匙在一批里只读一次，几个签名人同时读；核对通过的头和内容一次写入存下（IndexedDB 的一个事务，全存或全不存），本机的索引跟上，然后才通知。核对不过的丢掉，其余照存；签名人的钥匙一时读不到的那几条不存，这个集合留到以后再读。没跟着来的内容按 CID 取，一次最多 `fetchLimit` 个，取回的一组也一次存、通知一次；一批的头都先存下，所以同一页里的删除记录排在哪里都算数，被删记录的内容不取也不存。单独到的一条（`zu-live` 说到的、本人刚写的）是只有一条的一批，马上通知。 |
| 通知 | 一批记录变了，`store/changed` 每条发一次，`store/batch` 整批发一次，`ctx.store.watch` 的每个监听者整批最多叫一次。所以读一个几千条的集合，页面按页数重画，不按条数。听 `store/changed` 的只做和本机记录总数无关的事（清一个缓存、记一个数、定一个稍后的重画）；要把一类记录重读一遍的活挂 `store/batch`，`ctx.city` 重算城的状态就是这样。一起入队的记录、一次请求送出去的记录，送达状态一起变，也是一批。同一台设备的另一个页面收了一批，这个页面也整批听到一次。 |
| 对齐 | 第一次用查询读全（`zu-recs`，带 `all`），新的在前，一次最多读 `maxPages` 页；第一页一到，等着的查询就回答，后面几页接着读。每读完一页把读到哪里（回答的 `next`）和集合存在一起，断了、重开页面都从那里接着读，读完再比一次差别，补上读的时候新到主机的；这时本机已有第一页，查询不再等。读不完的集合留着读到的部分，列在 `ctx.sync.status().cut`。以后用 `zu-diff` 比差别，缺的按 CID 取（`rasl`），一批 `fetchLimit` 条，取回的一批一起存（下面的「收」），一次比较最多取 `maxPages` 页那么多条；本机一条都没有、缺的又多过 `fetchLimit` 时，才用查询重读。`zu-live` 的事件说有一条新记录到了主机：本机没有，就随机等一会儿（最多 `liveJitterMs`，免得各台设备同一刻去问），再按 CID 只取这一条，主机查一次索引就够，不用每台设备各让主机过一遍整个集合；正在第一次读的集合也这样取。主机给不出、或者验不了，才比这条记录所在的集合；连不上或主机忙，不取也不比，留给重新连上以后的比较。前面的还没取完、后来的事件又多过 `fetchLimit` 条，就不再一条条取，每个集合比一次。流打开时比一次，断过以后再比一次。没有流时按 `staleMs` 定时比。 |
| 城的公共数据 | 和别的集合一样（0158）：应用要哪几个圈就问哪几个，比如写给本城的 `ev/*`，第一次用查询读、以后比差别、有事件按 CID 取，都照上一行；城自己的记录是 `by` 写城的集合。取回的留在本机，断网照用。设备不另存城的日志；0.3.15 到 0.3.23 版存的那一行（`log\|<城的 DID>`）不再当成集合，留在原处。 |
| 城的状态 | 管城记录（`city/role`）或邀请到了本机，`ctx.city` 就照本机有的记录重算（挂 `store/batch`）。`ctx.city.refresh()` 先让城的治理链和主机对齐、再算，但只在该对齐的时候问主机：上一次对齐过了 `freshMs`（默认 5 秒）；或者其间有管城记录、邀请到了本机，本人刚写的也算，主机可能跟着签了别的；或者调用方带 `{ force: true }`，它马上要按主机现在的状态做事（活动报名前问谁是主办、升级时按本人的职务签名）。其余时候用本机已有的记录算了就回答，治理链和别的集合一样由 `ctx.sync` 保持对齐（上面的「对齐」）。所以应用在记录每变一次时读一遍城，不会每次都去问主机。问了主机也最多等 `REFRESH_WAIT_MS`，连不上就用本机的。 |
| 只有主机收下才算数的记录 | 管城记录（`city/role`）和写入时带 `confirmed` 的记录（先到先得的名字）：等主机的回答，连不上就失败，不进队。 |
| 文件 | 见下面「文件」。 |
| 还没做到规范的地方 | 管城记录离线时不留在设备上等，而是直接说要联网（specs/city.md 写的是留着，联网后再签一遍）。一个人的数据不按句柄去找他自己的主机；别的城的主机只在这个网页记着那座城时才问（`ctx.places`，下面「一个网页里的几座城」）。 |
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

平时页面上没有一个关于网络的字。要说的时候只在三个地方说，都由 `ui-city` 画（模型 `src/state.ts` 把 `ctx.sync.status()` 折成源，字在 `src/status.ts`，部分在 `src/client/`），应用不用管：

| 地方 | 说什么 | 从哪里来 |
|---|---|---|
| 城名旁边（桌面的城名、每页顶栏右边城的标记） | 「离线」：到不了本城。「身份未注册」：目录里没有本人的身份，要本人给恢复密钥，在这之前什么都不送，所以不说几项在送；按它，或按一个要城答复的按钮，弹出「身份未注册」那张纸（`ui-identity` 的 `client/register.tsx`，发现时自己弹一次；一句话、恢复密钥、重新注册、以后）。「正在 PLC 注册」：设备正在自己重新注册，超过一秒半才说。「正在发送 2 项」：有记录在路上，超过一秒半才说。别的时候什么都没有 | `ctx.sync.status()` 的 `link`、`held`、`pending` |
| 点城名打开的城的面板 | 列出本城和这台设备知道的别的城，可以切换；一切正常时不说连接。有事时只说一行：离线 · 更新于 今天 21:24、正在连接…、身份未注册 · 2 项未发送、2 项未发送 | `link`、`syncedAt`、`held`、`pending` |
| 顶栏下面一行 | 一条路：左头是这台设备，右头对着城的标记。平时是一根发丝线，什么都不说；它一直在、一直一样高，说什么都不推动下面的内容。有记录在送：一粒像素带着尾迹从左走到城，送到时路亮到城、城徽散一圈涟漪；第一次读：「同步中」，城的内容从右头铺过来，读完整条变绿、三圈涟漪；离线：路断成静止的虚线，左头写「更新于 今天 21:24」，离线时写的记录一条一粒停在左头，城徽的窗暗下来；正在连接：虚线朝城走，城徽一明一暗。暗色下路上的光是灯火色 | `link`、`syncedAt`、`first`、`pending`、`held` |
| 桌面的城名按钮 | 顶栏下那一行要说的，在城名下面一行说（「离线 · 更新于 今天 21:24」），前面一个小路标；按钮一直 44px 高 | 同上 |

连接时断时续时（信号弱，手机在 Wi-Fi 和流量之间切换），页面不跟着每一次变化改口：断了要持续一秒半才说「离线」，一闪而过的不说；连回来先说「正在连接…」（顶栏下那条虚线朝城走），连上持续三秒才算回来，中途又断就回到「离线」，不会先说回来了再收回。这一步在 `ui-city` 的 `src/steady.ts`，`<html data-link>` 也照它写，记录旁的「未送出」「送出中」因此不跟着来回翻。

一条记录自己的状态写在那一条旁边，由列出它的页面写：写在本机、本城还没收下的（`pending`），离线时是「未送出」，在线时是「送出中」；送到了就不说话。两个词都在页面里，由 `<html>` 上的 `data-link` 决定显示哪个（样式类 `unsent`；工具包的 `ui.unsent(item)`）。

要等主机回答才算数的那一步（`confirmed` 的写入、管城记录），按钮的组件读 `useLink`：离线时按钮不能按，字后面写「 · 要联网」（城的面板的「申请加入」，身份各页的「新建」「登录」「我可以用已登录的设备」）。按钮只是不让白按；连不上时写入本身照样失败，判定在 `ctx.store` 的写入里。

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

工坊里的应用的源码在 `market/<短名>/`，写法见 [market/README.md](market/README.md)。它们不随 pol 启动：`npm run build:market` 把每个应用连同工具包（`packages/app-kit`）打成一段脚本，页面在 `/market/` 提供这些脚本，工坊把它们和居民发布的应用列在一起（制作者写「随 pol」），本人装了才运行。没有人替它们签发布记录：代码和 pol 自己的代码来自同一个页面。城可以按应用 ID 下架其中一个。pol 不再发布的应用（`market/` 里删掉了，页面的目录 `/market/index.json` 不再列出），工坊读到目录时交给名册从设备上拿掉（`apps.ts` 的 `retire`，0167）：和下架一样不算本人的选择，不记、不同步；目录没读到时不动。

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
| 2 | 文件与图片 | 主机的 `blobs` 已有；设备的 `ctx.files` 已有（存、送、读、内核的 `show`）；界面还没有按 CID 显示的图片部件 | 档案馆、广场、花园、录制、活动封面 |
| 3 | 应用给应用留插槽 | 插槽注册表：应用声明自己页面里的位置 | 现场、录制、回声进到活动页里 |
| 4 | 记录的实时订阅 | 已有：`ctx.store.watch`，由 `ctx.sync` 听主机的 `zu-live`，按 CID 取新记录；应用的页面在记录变化时自己重读 | 现场、布告栏、活动签到 |
| 5 | AI、转写、取链接卡片 | 主机上三种服务的提供者；录音是设备内核的服务 | 现场的全场观点、档案馆整理、录制 |
| 6 | 网站托管 | 个人页已有（garden，`/@名字`，由页面读记录画出）；还缺主机直接出网页（不跑脚本也能看、能被搜到） | 花园 |
| 7 | 外部平台 | 主机上的提供者（Social Layer、传播追踪） | Social Layer、回声 |
| 8 | 相机扫码、设备直连 | 设备内核的服务；在地传输的主机一面已有（`packages/host` 的 `near` 一行：谁看得见谁、握手的信箱、iroh 中继的放行，名片由主机验签；部署里另起 iroh 中继 `pol-iroh-relay`） | 健康服务台、护照、在地传输 |
| 9 | 检测室 | 主机上的服务；应用进健康组（`isolate`） | 健康、健康服务台 |
| 10 | 化名 | 签名服务按应用加标签派生钥匙 | 现场的匿名想法 |

### 城的服务

能力 5 到 7 落在主机上：八种服务，各是 `pol-host` 里的一行（`packages/host/src/plugins/`），默认关，城的 patch 打开哪一行，就加载哪一种（`{ op: "disabled", id: "ai", disabled: false }`）。每一种都经 `zu-svc` 列出、调用，只为配置里的 `who` 列出；协调者另外总能看到要钥匙的服务，去读它的 `state`。应用怎么调，见 `packages/host/SERVICES.md`。

| 服务 | 谁能调 | 请求 | 回答 | 配置字段 |
|---|---|---|---|---|
| `ai` | 居民（`who`）；`state` 只给协调者 | `chat { messages: [{ role, content, tool_calls?, tool_call_id? }], json?, max?, think?, tools? }` | `{ text, calls?, model, tokens, cut }` | `base`、`model`（默认 DeepSeek、`deepseek-flash`，同 V0.2）、`keyEnv`（`DEEPSEEK_API_KEY`）、`who`、`perDay`（30）、`cityPerDay`（200）、`maxTokens`、`defaultTokens`、`maxChars`（80000）、`maxMessages`（60）、`running`（4）、`timeoutMs`、`probeMs`（1 小时） |
| `stt` | 居民；`get` 只给开始这件活的人 | `start { ref?: CID \| audio?: bytes, mime?, lang? }`；`get { job }` | `{ job }`；`{ done, failed?, text?, tokens?: [{ text, start, end, speaker? }] }`（毫秒） | `base`、`model`（Soniox、`stt-async-v5`）、`keyEnv`（`SONIOX_API_KEY`）、`who`、`langs`（zh、en）、`perDay`（40）、`cityPerDay`（200）、`running`（4）、`maxBytes`、`waitMs`、`pollMs`、`keepMs`、`probeMs`（1 小时） |
| `link` | 居民 | `card { url }` | `{ url, kind, title, desc, site, image }` | `who`、`perMinute`（30）、`running`（6）、`maxBytes`（512 KB）、`timeoutMs`（15 秒）、`cacheMs`（10 分钟） |
| `shot` | 居民；`get` 只给开始这件活的人 | `start { url, width?, height?, full? }`；`get { job }` | `{ job }`；`{ done, err?, failed?, ref?: CID, mime?, size?, width?, height?, url?, at? }`（图是主机的 blob） | `browser`（无头浏览器的路径，打开时必填）、`sandbox`（开）、`who`、`perMinute`（5）、`perDay`（60）、`cityPerDay`（600）、`running`（2）、`width`×`height`（1280×800）、`maxWidth`、`maxHeight`、`fullMax`（8000）、`format`（jpeg）、`quality`（80）、`maxBytes`（4 MB）、`netBytes`（64 MB）、`timeoutMs`（30 秒）、`settleMs`、`cacheMs`（6 小时）、`keepMs`（1 天） |
| `geo` | 任何人 | `find { q, lang? }` | `{ items: [{ label, place }] }` | `base`（Photon）、`who`、`perMinute`（60）、`anonymousPerMinute`（600）、`limit`（6）、`timeoutMs`、`cacheMs` |
| `feed` | 任何人；订阅地址公开 | `url { show: "<did>~<slug>" }`；`GET /.well-known/pol-feed/<did>~<slug>.xml` | `{ path, url }`；RSS 2.0 | `origin`、`language`（zh-cn）、`maxEpisodes`（500） |
| `sola` | `state`、`pull`：居民；`code`、`login`、`logout`：协调者；`push`、`cancel`：协调者和策展人 | `code { email }`、`login { email, code }`、`push { group, event: { title, start, end?, about?, tz?, kind?, url?, venue?, image? }, id? }`、`cancel { id }`、`pull { group, from?, to? }` | `state`：`{ on, broken, account? }`；`login`：`{ account }`；`push`：`{ id, url, status }`；`pull`：`{ events }` | `base`、`web`、`who`、`timeoutMs`、`auto`（自动收入，默认关）、`pullMs`（10 分钟）、`maxNew`（60） |
| `art` | 居民；`get` 只给开始这一轮的人 | `start { prompt, n?, aspect? }`；`get { job }` | `{ job }`；`{ done, drawn, failed?, pictures: [{ ref: CID, mime, size }], model?, at? }`：每张图是主机存的 blob，按 CID 在 `/.well-known/rasl/<CID>` 取；没有记录引用的，`keepMs` 后删掉 | `base`、`model`（OpenRouter 的图片接口、`google/gemini-2.5-flash-image`）、`keyEnv`（`OPENROUTER_API_KEY`；城自己的钥匙存在 `openrouter` 这个名下）、`who`、`perDay`（12 张）、`cityPerDay`（80 张）、`maxPictures`（一轮 4 张）、`running`（2）、`maxChars`（1000）、`maxBytes`（8 MB）、`resolution`（1K）、`timeoutMs`（每张 2 分钟）、`keepMs`（1 天）、`probeMs`（1 小时） |

- **钥匙**：服务商的钥匙从主机的环境变量读，变量名是这一行的 `keyEnv`。配置会被 `pol --dump` 打印，环境变量不会。钥匙不从记录读，不进日志，不出现在回答里。城自己的钥匙（协调者在大使馆配的，或升级从 V0.2 带过来的）存在主机数据目录的 `svc-keys/<城>.json`（`svc-kit.ts` 的 `cityKeys`，只有主机能读），有就先用它。别的插件改了这个文件里某一项服务的钥匙，发运行事件 `svc/key`（只带服务名），那一行当场换上，不等重启。
- **没有钥匙**：服务照样加载，但只列给协调者；`state` 回 `missing`，别的调用回 `busy` 并说没配钥匙。居民的设备上这项服务不出现，「服务」页显示不可用。
- **钥匙的状态**：要钥匙的服务都有 `state`（协调者）和 `key` 两个调用，回答是同一个形状，定义在 `svc-kit.ts`（`STATE_CALL`、`KeyReport`）：`key` 是一个词：`ok`、`missing`、`invalid`（服务商拒了，401、403）、`empty`（没有余额，402，或服务商说付不了）、`unknown`（还没问过）、`unreachable`（上次问时连不上；已经是 `invalid`、`empty` 的不改）；`at` 是服务商上次这样说的时刻；`from` 是 `city`（城自己的）、`host`（主机环境变量）或空；`provider`、`model`；`probed` 是主机上次自己去问的时刻；`balance` 是服务商说的余额，十进制数字写成字符串（`"110.00"`：数据模型没有浮点数，服务商自己的写法原样留着），`currency` 是 ISO 4217 的三个字母；`failed { word, status, at }` 是上次失败的调用或探测：svc.md 的词、服务商的 HTTP 状态（连不上是 0）、时刻。回答里没有钥匙，也没有钥匙的前缀或指纹：状态挂在正在用的钥匙旁边，换钥匙就从头记起，用不着说它属于哪把钥匙。真的调用遇到 401、402 照样改这个状态。
- **探测**：每一行只给出「怎么问自己的服务商」（`Prober`：`ai` 问 DeepSeek 的余额 `GET /user/balance`，`stt` 问 Soniox 的模型表 `GET /v1/models`，Soniox 的接口不给余额），什么时候问由 `svc-kit.ts` 的 `KeyProbe` 管：这一行加载时、城的钥匙换了时（`key` 调用、`svc/key` 事件）、协调者要查时（`state { check: true }`），和每 `probeMs`（默认 1 小时，上下浮动十分之一；`0` 是不自己问，只在协调者要查时问；不足一分钟的在加载时报错）。一次探测最多 15 秒，同时只有一次，不挡居民的调用；这一行卸下，计时器跟着撤。日志只写服务商和状态码。几种服务的状态由设备一个一个问（大使馆就是这样），主机不另给一张总表。
- **用量**：按人按天、按城按天，记在内存里，主机重启就清零，和 V0.2 一样。超了回 `full`；服务商连不上、太忙、出错回 `busy`。
- **Social Layer 的登录**：令牌存在主机的数据目录 `sola/<城>.json`，只有主机能读。
- **Social Layer 的自动收入**（`src/plugins/sola-intake.ts`，V0.2 的 `solaauto.py`）：`auto` 打开时，主机每 `pullMs` 一轮，对能审的人交给本城的每个组（算数的 `sola/auto` 里最新的一条开着、`key` 是本城的 DID，且本城还订着这个组：算数的 `sola/follow` 里最新的一条开着），读 Social Layer 的公开列表（不用钥匙），以城的钥匙签 `ev/event`（城写给城，键 `sola-<那边的编号>`），那边改了、取消了跟着改，每轮的结果签进 `sola/host`。这是主机替城签的第三样，和开放准入、城的名字同类：签的是能审的人定下的事。授权和订阅按签的那一刻判（zumind 0152）：签的时候签名人是策展人或协调者，才算数；「那一刻」看城的治理链上 `at` 不晚于这一条的那些记录叠出来的职位（`@pol/zu` 的 `officeTerms`、`heldAt`；主机读 `ctx.cities.terms`，设备读 `ctx.city` 视图的 `terms`，`kinds/events.ts` 的 `reviewerAt`）。之后卸任不影响它，直到签的时候能审的人签一条更新的把它关掉，或者授权人撤回；签的时候不能审的人签的，以后被任命也不算。看到的样子存在 `sola/<城>.intake.json`。授权关掉、本城不再订这个组时不再签，收进来的那几场也不再进日历（`kinds/events.ts` 的 `takenInNow`）；授权人卸任不算。把城的活动送出去仍由能审的人的设备做。
- **设备一面**：见「能力 seam」的「应用怎样调一种服务」。
- **链接截图**（`shot`，V0.2 的 `shot.py`）：每张图起一个无头浏览器（`src/shot-chrome.ts`，经 DevTools 协议的管道驱动），它只能经本机的一道闸出网（`src/shot-gate.ts`，127.0.0.1 上的 HTTP 代理）：闸对每一个请求只放 80、443 端口和公网地址，连的是查过的地址。图存成 blob，没有记录引用的过 `keepMs` 丢掉。
- **画图**（`art`）：一张图大约 0.04 美元，比对话贵，所以额度按张数算，默认小：一人一天 12 张（四张一轮，三轮），全城 80 张，一人同时一轮，全城两轮。服务商只给 PNG、JPEG、WebP（看开头的字节，不信它说的类型；SVG 能带脚本，不收）。OpenRouter 回 403 是提示词被拦或这个账户不能用这个模型，不算钥匙坏了。探测问 `GET /key`：普通钥匙能问，`limit_remaining` 是这把钥匙自己的额度（美元），没设额度的钥匙不说余额；账户余额（`/credits`）要管理钥匙，城不交这种钥匙。知道钥匙 `invalid` 或 `empty` 时，新的一轮当场回 `busy`，同时在后台再问一次。
- **还缺的**：按链接代取图片没有搬过来。

### garden：居民在城里的空间

`packages/garden` 是第一个主机、设备两面都有的插件，照上面的分法做：

| 面 | 行 | 做什么 |
|---|---|---|
| 主机 | `@pol/garden/host` | 居民签一条 `garden/name`（键是名字）取名，主机在 `records/check` 里判：名字合法、签的人是居民、没被别人占；一人一个，撤掉记录就放回。数每个人存了多少记录，超了额度的回「full」：居民按 `quota`（默认 200 MB），非居民按 `guestQuota`（默认 10 MB，zumind 0140）。撤回照收。接口 `/.well-known/pol-garden/name/<名字>`、`…/of/<DID>` |
| 设备 | `@pol/garden/device`（boot 组） | `ctx.garden`：按名字找人、看一个人的空间，应用可调 |
| 页面 | `@pol/garden/client`（`pol-page` 的行 `garden-ui`） | 居民的页 `/@名字`：在 `main` 里登记（键 `garden.person`），地址也由它登记；留出位置 `garden.reader` 给画居民的页的应用，那里没有东西时说「未找到花园」 |
| 应用 | `market/garden`（花园） | 块式编辑器写自己的网站，签名发布，取名字；界面插件（`src/client/`）画编辑器和 `/@名字` 的访客页（填 `@pol/garden/client` 留的位置 `garden.reader`） |

页面认 `/@名字`，不登录也能看。名字由主机按记录到达的先后定，名字表是主机自己的话，和句柄表一样；配了 `domain` 就同时发成句柄 `<名字>.<domain>`。V0.2 给没有名字的人的地址是 `/@` 加身份号的前 16 位十六进制：城替他留着网站或名字时，主机照样答这个地址是谁（替身，或城说接续他的 DID），上传的网站也在这个地址下出；别人不能把它取作名字。文件（`blobs/`）全主机按 CID 只存一份，还没算进每个人的用量。

### pub：公共数据的整理

公共数据分三层（zumind 0149；原件是什么由 0158 改定）：

| 层 | 是什么 | 存在哪 |
|---|---|---|
| 原件 | 本人签的记录，城签的也是；城的公共数据是全城目录里写给本城的那些圈（上面「主机的存储」） | 各人自己的那一本，在主机上；设备取回它要的圈，存在本机 |
| 事实 | 方法沿原件走一遍整理出来的：一场活动的内容、主办、审核、撤下没有、报名、签到 | `pub`：一份缓存，不签名，随时能从原件重算 |
| 视图 | 事实加上谁在看、现在几点 | 各应用，不存 |

方法在 `packages/app-kit/src/pub/`（`@pol/app-kit/pub`）：纯函数，带版本，不读时钟、不联网，主机和设备跑同一份；现在有活动一种（`eventsMethod`）。引擎在 `packages/pub`（`@pol/pub/core`）：按编号一条一条走，边走边按 zu 的规则算城的职权，把记录交给读它那一类的方法。编号原来由城的日志给；0158 去掉了城的日志，不再用这个编号以后按什么排先后，是 0158 的未决问题，引擎暂时照旧。规矩：

- 职权按记录在城的顺序里那一刻判：审核来的时候审核人在任，就一直算，后来卸任不改。
- 后来的显示决定不抹掉事实：撤下的活动，报名和签到照留，`binned` 只是一个标记。
- 签到的人在那一刻的主办名单上，签到就算这个人来过，报没报名都算。
- 同一时刻先比时间，再比 CID。
- 时间用 `at`；知道城什么时候收到时，`at` 早于收到 3 天以上或晚于收到 60 秒以上，就用收到的时间。0158 定了主机收到的时间不再参与判定，这条宽限规则怎么改，改之前先给负责人看（0158 未决问题）；现在没有收到的时间，就用 `at`。治理照链的规则。
- 本机写了、城还没编号的记录放在最后算，界面马上看得到；编号到了按位置重算。

V0.2 留下的也读（城签的读法 `v02-ev/*` 和 `v02/link`：`packages/upgrade` 的 README、`kinds/v02.ts`；读法的类型是它代表的记录的类型在类前面加 `v02-`，zumind 0159，所以这个方法只拿到活动那一类的读法，方法的 `classes` 里是 `v02-ev`）：和 `readV02` 同一份读法（`v02ArchiveOf`），日历和 `calendar()` 给的一样。旧版条目是升级时城一次签进来的，在城的顺序里的位置说明不了 V0.2 的先后，所以旧版的通过与否、签到按 V0.2 的时刻和旧版的主办名单判，作者重签的记录沿用旧版条目的时刻；替身按城最新的 `v02/link` 算作接续它的人（这不是职权，不按位置判）；旧版的审核不定结果，V0.2 的结论是 `listed`，作者重签的那一场照它免审。键是旧引用的报名、通过与否、签到、审核跟到这一场现在的记录。和 `calendar()` 有意不同的两处：活动开始以后才签的报名不算（照活动应用），旧版的签到照算。

还没有接进主机、设备和应用。

### 一个网页里的几座城

zumind 0157。页面显示哪座城由地址定：页面自己的城（主机给页面的那座）地址不带前缀（`/plaza`）；别的城地址开头是它的句柄或 DID（`/zuchiangmai.com/plaza`、`/did:zu:…/plaza`）。页面启动前由 `packages/client/ui-layout` 的 `place.ts` 认出是哪座城；这个前缀交给 `ctx.layout`（`ui-layout` 一行的配置 `prefix`），页面读的路径不带它，换页时由它加上；地址里写着一座页面不显示的城（页面自己的、找不到的），打开时由 `ctx.layout` 去掉。应用的短名、人的 `/@名字` 都不带点和冒号，不会撞。

| 事 | 做法 |
|---|---|
| 认城 | 本机只记城的 DID（`ctx.places`，存在本站的 localStorage）。要连一座城：到目录取它的 DID 文档，`pol`（`city`）服务的地址就是主机，主机的 `pol-city` 说的 DID 对上才连；句柄两头都认（`zu-did`）才用在地址里。断网用上次查到的 |
| 换城 | 城的面板里选一座：页面在这个网站上换到那座城的地址，整页重新启动、重播降落；钥匙在这个网站里，不用再登录 |
| 页面那一树 | 显示的那座城的行（`link`、`host`、`city`、`garden`、名册……）照常配给它；名册按城存（`pol.apps.<DID>`，页面自己的城还是 `pol.apps`） |
| 后台 | 页面自己的城（换到别的城时）和本人住的、等准入的城，各一组 `link`、`city`、`sync`，组里隔离（加载器的 `isolate`）。只同步，不跑应用 |
| 记录送到哪 | 写给某城的（`to`）交给那座城的 `sync`；个人的交给页面自己的城；读一个不写城的集合，问显示的城。每个 `sync` 只送、只比自己那座城的 |
| 应用 | 只能写给它所在的城或不写城（`ctx.store` 写入时判，行名以 `@app/` 开头的）。内核和随 pol 发布的插件不受这一条限制 |
| 新动静 | 别的城有别人写来的新记录到了本机，签的时间晚于本人上次看那座城，城名旁一个点；在设置 › 城里可以按城关掉 |
| 主机一侧 | `cities` 行的 `handle` 写进城的 DID 文档；`endpoint`、`handle` 和目录里的不一样时，每次启动以城的轮换钥匙签一条更新；`zu-did` 对城的句柄答城的 DID |

### 城的索引：按名字和网址找城

目录（正式 `https://plc.zuzalu.ink`、测试 `https://devplc.zuzalu.ink`，did:plc 的 fork）只按 DID 查文档、给出全部操作（`/export`），不存城的名字，也不搜（zumind 0016）。按名字找城的是目录旁边的另一个程序 `@pol/city-index`（zumind 0153），照 Bluesky 在 PLC 目录之外由 AppView 答 `app.bsky.actor.searchActors` 的分法：

| 步 | 做什么 |
|---|---|
| 读 | 按序号接着读目录的 `/export`（开发目录 `packages/devdir` 也给这个接口，格式和 did:plc 的一样），留下 DID 文档里有 `city` 服务的 DID；DID 换了网站，先不信，等新网站核对 |
| 核对 | 到那条服务的网址取 `/.well-known/pol-city`，那里说的 DID 和目录里的对上才收（两个方向）；城的名片写着 `listed: false`（大使馆「城的资料」里取消公开本城）就不列。网站连不上时按它上次说的列 `keepMs`（默认 3 天）；没回答的网站隔 `retryMs` 再问，翻倍到 `recheckMs` |
| 答 | `GET <目录>/cities?q=&limit=` 回 `{ cities: [{ did, name, about?, origin, handle? }] }`：名字就是它、名字开头是它、名字里有、句柄或网站里有、简介里有，依次排；`q` 空就按名字列全部。谁都能读 |
| 存 | 读到哪一条、每座城上次怎么说，记在 `file`；这是从目录和网站算出来的，扔掉也能重新读出来 |

`pol-dev` 组合包里有这一行，默认关：起 dev profile 的测试都要它的端口。预览在 `deploy/polis.exe.xyz/layer.json` 里打开，nginx 把 `/directory/cities` 给它；索引和城在同一台机器上，连不上自己的公网地址，所以用 `via` 到 `127.0.0.1:4100` 问。正式目录旁边怎么跑，等正式上线（0153 未决问题）。页面问的地址是目录的地址加 `/cities`。

## 记录

Zu 记录是唯一的真相。

**界面可见即已记录。** 界面上的每一个状态都能从记录重建。新的持久状态要一种新的记录种类。不另开存储。记录先记在本机；「已送到本城」是另一件事，没送到时界面标出来。

**投影。** 投影服务把记录折叠成视图。应用就是视图（0024）：它读记录，算出自己的状态。

本机的配置和变量不是记录：本人的 patch 和变量库只存在本机（0121）。

本人的私人数据是记录，但只有本人读得到（0163、0164）：类型 `me/box`（类 `me` 只放本人自己的、封好的东西，和公开的类分开；只用这一个类型，用途由不透明的键分开，类型名不说出用途），本人签名，不写给任何人，正文用从签名钥匙派生的钥匙加密（`packages/device` 的 `self-key.ts`、`sealed.ts`），键也由这把钥匙算出。它照普通记录同步，所以跟着人到每台设备。封存和开封只在签名服务里（`sealOwn`、`openOwn`、`slotOf`），不在 `appSurface`，应用碰不到。现在用它的只有应用名册（`roster.ts`）。主机和旁人看得到的是：这个人有这样一条记录、什么时候改过、有几个 1 KiB。

## 事件

事件在三个域里提供扩展点。

- **记录事件**：一条记录到了。持久，重启后能从记录重放。
- **运行事件**：进行中的工作，例如服务的来源换了、一个流开始了。
- **能力事件**：给一个 seam 挂策略和适配器，不必互相引用代码。

设备上外壳听的运行事件：`sync/status`、`link/state`（城名旁边的词）、`apps/changed`（应用名册变了：装了、卸了，或者一个应用换了名字或图；桌面的磁贴跟着变）。

设备上记录变了有两个记录事件：`store/changed` 每条记录一次，`store/batch` 一起变的记录一次（「设备和主机之间」的「通知」）。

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
| 类型 | 随 pol 来的八种服务（ai、stt、art、link、shot、geo、feed、sola），`ctx["svc.<名>"]` 的类型从它的说明来（`@pol/zu` 的 `service()`、`ServiceClient`，`app-kit` 的 `CityServices`）：调用名、字段写错，类型检查就不过。主机一面用 `provider(说明, { 调用名: 函数 })`，少一个调用也不过。主机和设备每次调用都按说明核对输入和输出（设备一面是服务表的 `checkedCall`：输入不合回 `bad`、不发请求，回答不合回 `broken`），所以到应用手里的回答合来源声明的说明 |
| 授权 | 只有 `inject`，不另写行的 `intercept`：门面只给 `inject` 里写了的服务，工坊在应用页列出应用要的 `svc.<名>`；按「安装」就装上，不再弹卡片要本人同意（zumind 0150）。一种服务里没有更细的分别要本人点头（不像签名分记录种类），谁能调哪一个调用，由城的主机按声明判 |
| 谁在问 | 本人已知时，`HostLink` 读列表和每一次调用都带认证声明（specs/auth.md）：内核的 `ctx.keys.authorize` 以本人的钥匙签，不弹框（0142），不进签名日志，应用拿不到。规范规定一份声明只用于一次请求，主机记着用过的 nonce，所以每次调用都签一份新的，不缓存。本人还没登录时不带声明：只给居民的服务不列出，已列出的回 401 |
| 列表什么时候读 | 设备启动时（不等它）、本人登录或换人时、`ctx.link` 回到「通」时、一次调用回 `none` 时 |
| 失败 | 拒绝的是 `ServiceError`（`ctx.link` 的 `LinkError` 的子类）：`word`（同 `err`）是主机给的词，或设备自己的：`offline`、`timeout`、`auth`（401：要先登录）；`step` 是下一步，`message` 是给人看的句子。连接已经「不通」时立刻失败，不发请求。重试由应用自己决定，内核不替服务调用重试 |

## 插槽与界面

- 插槽：组件登记时声明的子插槽，就是它能渲染的插槽；声明即授权。
- 组件拿不到 `ctx`，只拿 props。
- 应用之间不互相引用代码：行为走服务，界面走插槽，数据走记录。
- 别人发布的插件照同样的规矩登记组件（0131）。
- 门 `ctx.views`（`packages/device/src/views.ts`）：应用用 `show(名字, 模型)` 把模型交给页面，门在应用自己的纤程上把它提供成服务 `model.<名字>`（和城的服务 `svc.<名>` 同样的起名），应用卸了就没了。只有核心行和发布者是 `pol` 的应用能交，别的发布者的应用在 `show` 里被拒。别人发布的应用交数据树（`register(位置, 画数据树的函数)`），由内核画。dsh 没有这一样：它的插件拿真的 `ctx`，自己提供服务；pol 的应用在隔间里，不能提供服务（0132）。
- 一个人叫什么是内核的 `ctx.names`（`packages/device/src/names.ts`）：本人的名片、城从 V0.2 带过来的名片、花园的名字；`names/changed` 说谁的名字变了。
- 图不由应用画：页面的 sprite 里有线条图标（`packages/client/ui-theme/src/icons.ts`，名字以 `a-`、`i-` 开头）和 V0.2 的 24 张图（`art.ts`，以 `p-` 开头），由 `ui-theme` 一行放进页面，视图只能用 `icon` 标签按名字取。应用清单的 `icon` 写 `p-…` 时，桌面磁贴、工坊、应用页的顶栏都用这张图和它在 V0.2 的底色、字色；写 `a-…` 时用七种颜色之一。出品和工坊是 V0.2「工坊」的两半，用它那一块（柱廊，陶土色）。
- 设备页面是单页应用，地址是路径（`/push`、`/workshop/app/<ID>`、`/app/<ID>/…`、`/@名字`），用 History API 换页，不重新加载、不重新启动设备的树；主机对所有路径回 `index.html`，`/.well-known/`、`/directory/` 留给主机和目录。地址和换页归 `ctx.layout`（`ui-layout` 一行，见「React 层」）：一页在它那里登记自己的地址，它答一个地址是哪一页；同源链接和浏览器的前进后退由它接住；旧的 `#/…` 地址、V0.2 的地址、应用的 ID 地址（它在短名上时）由它换成 pol 的（`packages/client/ui-layout/src/`）。换页时标签页标题换成「页面名 · 城名」，焦点移到页面，读屏软件念出页面名；后退回到原来的滚动位置。这几样是 `ui-layout` 的框架做的（`packages/client/ui-layout/src/client/frame.tsx`），在这一页画好以后做：React 把这一页提交了就算画好。

### React 层

设备的界面照 DeepSeek Harness 画（zumind 0144）：`packages/ui`，服务 `ctx.ui`。不自己写的三样直接用 dsh 的包，版本钉死（0.2.2-rc.5，npm 的 `next` 标签；V0.2 线上跑的是 0.1.7-rc.1，两版 pol 用到的接口相同）：

| dsh 的包 | 是什么 |
|---|---|
| `@deepseek-ai/dsh-client-ui-slots` | 插槽注册表，不依赖 React 的纯核心。声明即认领；条目卸了，它声明的子插槽和放进来的东西一起撤 |
| `@deepseek-ai/dsh-client-ui-renderer` | 把插槽接到 React 上。全程序只有这一处把 `ctx` 和 React 连起来 |
| `@deepseek-ai/dsh-client-store` | 放在 React 之外的状态存储（Zustand 加 Immer），只给「取快照」和「订阅」 |

它们要的 Cordis 给的是 pol 自己收的那一份（`packages/ui/src/dsh.ts`，全仓库只有这个文件引入 dsh 的包）。类型也用 dsh 自己的：tsconfig 把 `@deepseek-ai/cordis` 指到 `vendor/cordis`，所以 `ctx.slots` 的类型就是 dsh 的 `SlotRegistry`，pol 的插槽经声明合并进 dsh 的 `SlotMap`（`dsh.ts`），登记时插槽名、子插槽、注入面和组件的 props 都由编译器核对。dsh 的基础部件和停靠布局还没有接：部件库是 V0.2 的 18 个（`@pol/ui-kit`，下面）。

规矩照 dsh：

- 组件是普通的 React 组件，只拿 props，不自己接订阅。
- 数据从内核来，是一个「源」：只有取快照、订阅两个函数。登记时写在 `inject().hooks` 里，渲染器把它变成组件的钩子。
- 状态存储只放界面自己的状态（在哪一页、写了一半的字）。记录不放进去：记录在本机记录库里。
- 根（`root`）只有布局插件占：`ui-layout` 的框架声明 `main`（按键分派的页）和 `shell.overlay`（叠在上面的一列）。页面启动的最后一步把渲染器挂上 `<main id="app">`（`ctx.inject(["uiRenderer"], …mount)`，`apps/web/src/main.ts`），整页是这一棵树。

规矩照 dsh，写成了 [docs/前端质量标准.md](docs/前端质量标准.md)，`npm run check:ui` 按它扫代码；写法在 `packages/ui/README.md`：

- 一个应用一个包，两面：对象层在 `src/`（隔间里跑），界面插件在 `src/client/`（随页面发布，`./client` 出口只导出 `inject`、`apply`）。界面插件是普通的 Cordis 插件：它 `inject` `slots` 和应用的模型 `model.<应用>`，在 `apply` 里 `ctx.slots.inject("main", () => ctx.slots.register(…))`。
- 组件是普通的 React 组件，只拿 props，不自己接订阅。
- 数据是「源」（`@pol/app-kit` 的 `Source`、`cell`）：只有取快照、订阅两个函数，两次变化之间快照是同一个引用。登记时写在 `inject().hooks` 里，渲染器把它变成组件的钩子 `use<名字>(选择器)`。
- 状态存储只放界面自己的状态（在哪一页、写了一半的字）。记录不放进去：记录在本机记录库里。
- 浏览器能力（网络、本机存储、下载、相机）不在组件里，放在界面插件的 `apply` 里，做成源和动作。

这一层的行照 dsh 的名字和分工。`ui-renderer`（`@pol/ui/renderer`）把 dsh 的渲染器挂在根上：`ctx.slots` 是 dsh 的插槽注册表，任何插件都能登记；`ctx.uiRenderer` 把 `root` 画进一个节点。条目画的时候崩了，由它自己的错误边界退下，`ctx.slots.onEntryError` 记一行日志。会话作用域是 `ui-city` 的（下表）。`locale`（`@pol/ui/locale`）是语言：`ctx.locale` 的 `bind(域)` 是 V0.2 的 `domain(域)`，域里没有的句子再查共用的 `os` 域（dsh 的 `common`）；语言包到了或换了语言，`revision` 加一、发 `locale/change`。它装成 dsh 的语言面，所以登记时写 `locale: "<域>"` 的组件拿到这个域的 `t`，换语言拿到新的 `t`，树不卸。外壳的文字照旧经 `@pol/ui/words`。`ui`（`UiService`）不占 `root`，也不登记任何页（每一页由它的插件自己登记，下面「视图在插件自己的包里」）：它把健康的旧视图画进 `main`（下面「健康」），并用 `ctx.slots.provideRoot` 给每个组件标准钩子（`packages/ui/src/standard.ts`：`useMe`、`useApps`、`useLink`，按键的 `useName(did)`、`useFile(cid, 类型)`、`useTile(应用名)`；`useCity` 是 `ui-city` 给的，`go(地址)`、`toast(句子)` 和 `usePanelInfo` 是 `ui-layout` 给的），每个钩子只跟着它读的东西的事件变；`useTile` 是一个应用在桌面磁贴上说的话：模型的 `tile` 源，一个应用说了新的，只有它的磁贴重画。`main` 里的键：应用的是它的短名（短名里没有点，`SHORT_NAME`），外壳自己的页是 `shell.<名>`，核心插件的页是插件的名字（`app-hall`、`upgrade`），一个插件的第二个条目在名字后加点（`app-passport.handing`、`garden.person`），健康的旧视图是交出它的应用名；同一个键登记两次 dsh 当场报错，所以这几种不会撞。这几行（`ui-renderer`、`locale`、`ui-theme`、`ui-layout`、`ui-city`、`ui`，外壳的页 `ui-identity`、`ui-desk`、`ui-notes`，和核心插件的界面插件 `app-hall-ui`、`app-services-ui`、`app-passport-ui`、`app-push-ui`、`app-log-ui`、`app-workshop-ui`、`upgrade-ui`，居民的页 `garden-ui`，没有自己的页的应用的数据树 `ui-tree`）在组合包 `pol-page` 里，由 profile `page` 起；`ui-renderer`、`locale`、`ui-layout`、`ui-city` 和 `ui` 在页面的必需名单里：启用了却没有激活，启动失败，落地页写出原因。

新的界面插件照 dsh 的 `packages/client/` 放在 `packages/client/`，一个插件一个包：

| 包 | 行 | 做什么 |
|---|---|---|
| `@pol/ui-kit` | （不是行） | 部件库：V0.2 的 18 个部件（Radix 打底）和它们的样式（读 `@pol/ui-theme` 的设计变量），「未送出」的标记 `Unsent`，外壳的页的顶栏 `page-bar`（`PageBar`、`ShellPage`、`Picture`，和它们的样子 `.v2page`、`.v2bar`；城的标记和那一行是留给 `ui-city` 填的两个位置），内核画的 `Icon`、`Qr`、`Sigil`，工坊设计里几个包共用的类 `kiln.css`（`.btn`、`.card`、`.chip` …，画它们的包各自引入）。一个部件一个出口，页面只载用到的样式。`packages/ui/src/v02/ui/` 还留着四个转出口，给健康的旧视图引 |
| `@pol/ui-theme` | `ui-theme` | 照 dsh 的 `ui-theme`：`ctx.theme.getTheme()` 说现在是明还是暗（跟着系统，`<html data-theme>` 写了 `light`、`dark` 就照写的），变了发 `theme/change`；把图标和图的 sprite、图的底色放进页面；页面的设计变量 `src/tokens.css`（层叠层 `tokens`，开头写明页面的层的次序）由这一行引入，出口 `@pol/ui-theme/tokens.css` |
| `@pol/ui-layout` | `ui-layout` | 照 dsh 的 `ui-layout` 的名字和分工，实现是 pol 的（dsh 的要它的会话和主机）。行的模块是 `@pol/ui-layout/client`：提供服务 `ctx.layout`，并且只有它往 `root` 登记，框架（`client/frame.tsx`，dsh 的 `AppFrame`）声明 `main` 和 `shell.overlay`，提示条是 `shell.overlay` 里的一项。`panelInfo` 是一个源：现在在哪（去掉城的前缀的路径、查询、`#`、对到的页的键 `activePanelId` 和后面那一截 `rest`、从哪里打开、第几次换页、回来时的滚动位置）；经 `ctx.slots.provideRoot` 成为根上的钩子 `usePanelInfo` 和动作 `go`、`toast`。`go(地址, { replace })`、`back()`；`history.state` 里记 `{ from, y }`。页面用 `page({ key, exact, prefixes, title, wide, draws })` 登记地址，是登记它的插件的副作用；`draws` 说这一页由 `main` 里哪个条目画、给它什么 `sub`（设置由 `app-hall` 的界面插件画），不写就是这一页自己的键。装着的应用在短名或 `/app/<ID>` 上，不用登记：它的键是短名，没有自己的页就画数据树（`shell.app`）；找不到的地址画 `shell.missing`。保留名是内核的 `RESERVED_NAMES` 加登记的页占的第一段（0151）。框架引入页面给普通元素的底样式（`client/base.css`，层 `base`；按钮在这里去掉浏览器的边框、内边距和底色，样子由画它的页给）和外壳给每一页的（`client/shell.css`：宽页的宽度、读屏用的隐藏字、全屏应用的框 `.frame` 和回桌面的钮 `.home`、内核的确认框、`.muted` 等几个小类和文字按钮 `button.link`，层 `parts`） |
| `@pol/ui-city` | `ui-city` | 照 dsh 的 `ui-session`：把这一页显示的城装成 dsh 的会话作用域（`ctx.slots.installScope("session", …)`），键是城的 DID；一次页面加载只显示一座城（0157，换城是整页重新加载），所以只绑定一次。根上的 `useCity`（外壳显示的城名：主机的话，核过签名以后换成城签的）。城的模型（`src/state.ts`：到主机的路、本人在城里的身份、这台设备记着的城、搜城、申请入城，折成两个源和面板的动作）；界面（`src/client/`）：城的面板登记在 `shell.overlay`，三个 dsh 的 Component Factory 给别的页画：`city.bar`（页面顶栏，末尾是城的标记）、`city.line`（顶栏下那条线）、`city.button`（桌面的城名按钮） |
| `@pol/ui-identity` | `ui-identity` | 本机的身份：钥匙（IndexedDB，页面没有它时在内存里）在任何一页画之前装进内核的 `keys`；对象层的服务 `uiIdentity` 有几个模型（本人和恢复密钥在哪、新建、设备之间接收和交出、用恢复密钥登录），各出源和动作；界面插件（行的模块 `@pol/ui-identity/client`）把新建、恢复密钥、登录、扫码、找回、交出、连接、登录弹出页八页登记进 `main`，「我」的弹纸（桌面按本人的印记时经 `openMe` 打开；没有身份的人按桌面的「登录」经 `login` 去登录页）、需要时才问、身份未注册、桌面上保存恢复密钥的卡片登记进 `shell.overlay`（没确认存好时一张卡请人去保存恢复密钥那几屏；建身份的设备一直留着恢复密钥，存好以后两周、之后每半年照 Signal 的「验证恢复密钥」在桌面上出一张卡，`client/verify.tsx`）。保存恢复密钥只有两条路并排：密码管理器（复制密钥，本人自己粘贴进去，不靠浏览器的「保存密码？」）和恢复单图片（`client/sheet.ts` 在本机画一张 PNG：城名、日期、二维码里是 DID 和恢复密钥、账号、密钥、警示），然后请人从存的地方取回来确认：密码管理器填入、粘贴，或选那张图、在本机读二维码（`@pol/ui/qr` 的 `readImage`）；两条路的部件在 `client/keeping.tsx`，新建身份、升级、设置的恢复密钥、定期验证、用恢复密钥登录都用它们；城发句柄时，留着恢复密钥的设备把 `zu://<名字>.<城的域名>` 签进本人 DID 文档的 `alsoKnownAs` 第一位（`handle.ts`），设置里的「身份」一节放进 `hall.section`；没有身份、旧版留下身份的人从桌面带去升级页。行上只授权 `garden/name` |
| `@pol/ui-desk` | `ui-desk` | 桌面 `/`，照 dsh 式写（P2）：行的模块是 `@pol/ui-desk/client`，页面登记进 `main`，键 `shell.home`。磁贴读标准钩子（`useApps`、`useCity`、`useTile`）和这一行的源（各应用的图标、颜色、出没出错、给谁用；别人发布的应用放进 `home.apps` 的数据树，用 `TreeView` 画），每块磁贴只读自己的应用。顶栏中间是 `ui-city` 的组件工厂 `city.button`（`renderFactorySlot`，桌面不 import 它，它不在时什么都不画）；顶栏末端是本人的印记，按下请 `ui-identity` 打开关于本人的弹纸（`openMe`）；这台设备上没有身份时是「登录」（部件库的按钮），按下请 `ui-identity` 去它的登录页（`login`，`/receive`，页脚有新建身份），`ui-identity` 这一行不在时不画（负责人 2026-11-21）；保存恢复密钥的卡片是 `ui-identity` 自己叠在页面上的，不在桌面里 |
| `@pol/ui-notes` | `ui-notes` | 日志 `/notes`（行上只授权 `pol/note`），和找不到的页、旧版的地址、还没装的应用（`shell.missing`）。照 dsh 式写（P2）：两页是只拿 props 的组件，登记进 `main`；日志的模型（便条的源，读只读本机，`ctx.store.watch` 只看 `pol/note`；写一条的动作，断网照样写、标出没送到的）和旧应用地址上的等待（装着没有、还会不会自己来、等够了没有，`APP_WAIT_MS`）是源，在行的 `apply` 旁边；写了一半的字在登记时声明的 `store` 里。页的顶栏用部件库的 `@pol/ui-kit/page-bar` |

**界面插件的行。** 名册装上一个发布者是 `pol` 的应用时，在它的行旁边加一行 `app-<ID>-ui`（`packages/device/src/apps.ts`），名字是 `@pol-market/<应用>/client`，行上写 `inject: ["model.<应用>"]`：应用交出模型，这一行才起来；应用卸了，模型没了，它自己停，登记跟着撤。这一行只在页面的模块表里有这个界面插件时加（`packages/bundle-page/src/modules.ts`，`PolLoader.has`），所以命令行和测试设备的树不加。启动审计不把只在等 `model.*` 的行算作没起来。不把每个应用的界面行都写进组合包：装载器先导入行的模块、再等行上的 `inject`（`vendor/cordis-loader` 的 `entry.ts`），写进组合包就会在每次启动时载入所有应用的界面。

**样式放在哪。** 一个包画的类，样式在这个包里，由画它们的组件 `import`，随这个包上页面；`apps/web` 不放页面的样式（`index.html` 只有落地页内联的一小段，`check:ui` 的 `web-style` 查）。几个包都画的放一处共用的地方，画它们的包各自引入，不复制：设计变量在 `@pol/ui-theme`；页面给普通元素的底样式和外壳给每一页的在 `@pol/ui-layout`，由框架引入；工坊设计里共用的类在 `@pol/ui-kit/kiln.css`。层叠次序不靠样式表到达的先后（换成 `import` 以后由模块图定，开发版按模块求值的先后插 `<style>`，构建版按分块加载的先后插 `<link>`）：共用的规则在层叠层里，次序 `tokens, base, v02, parts`，每张带层的样式表开头都写这一行，先到的那张定下次序；`v02` 是 V0.2 的盒子 `.v02` 里给普通元素的默认样子和对页面底样式的还原（`@pol/ui` 的 `v02/`），在页面的底样式之上、部件之下。各包自己的规则不进层，所以不论先后都压过层里的，和这些规则原来在 `index.html` 里最先加载时一样（docs/前端质量标准.md 第 27、28 条）。

**健康。** 健康（`market/health`）和别的应用一样两面：对象层交出模型（`ctx.views.show("health", 模型)`，`src/model.ts`：本人和城的源、健康空间的密钥和草稿区），界面插件在 `src/client/`（`@pol-market/health/client`）。它的页的数据在本机一个加密的 SQLite 库里（浏览器的私有文件系统，库由 worker 开），化验单识别、Apple 健康导入、WHOOP 都在页面这一面；这些碰浏览器的东西在插件的 `apply` 里接（`client/wire.ts`，第一次画页时才载入），交给组件的是源（`useDb`、`useInbox`……）和动作。页面画在 V0.2 的盒子 `.ui-root.v02` 里（底样式 `packages/ui/src/v02/style.css`、`v02.css`，这两张是所有 `.v02` 盒子的，归样式）。

别人发布的应用交数据树：内核的 `checkView`（`packages/device/src/view.ts`）查它能不能画、每个元素画成什么，`TreeView`（`packages/ui/src/tree/`）用 React 画。装着的应用在 `main` 里没有自己的页时，`ui-tree`（`packages/client/ui-tree`，`pol-page` 的行 `ui-tree`）在它的地址画它放进 `app.page` 的数据树，上面是外壳的顶栏；应用没起来、界面在等新的包、没有页，各说一句。页面不画视图的地方（测试设备），应用自己的 `app.page` 照旧。

**视图在插件自己的包里。** 界面照前端质量标准第 1 条放在自己包的 `src/client/`，是严格的 `.tsx`，只拿 props，对象层交给它的是「源加动作」。核心插件也是这样，比如升级（`packages/upgrade/src/client/`，`@pol/upgrade/client`，组合包 `pol-page` 的行 `upgrade-ui`）：它的行把步骤表做成的 `guide` 提供成服务 `model.upgrade`，界面插件把页登记进 `main`，键是 `upgrade`；`/upgrade`、`/upgrade/key` 也由这个界面插件登记（`ctx.layout.page`，`/upgrade/key` 经 `draws` 给页 `sub` `"key"`）。设置（`/settings`、`/me`）、日志（`/settings/log`）、护照（`/passport…`，地址里的邀请也由它交给护照）同样各自登记自己的地址；几页的前缀都对得上一个地址时，最长的前缀答它，和登记的先后无关。

照 dsh 式写的：外壳的页、核心插件、工坊里除健康以外的 14 个应用；照着抄的样板是布告栏和水钟。

## 新行为的归属位置

| 目标 | 机制 |
|---|---|
| 加一个应用 | 新建 `market/<短名>/`，清单写在 `package.json` 的 `pol` 字段，照 market/README.md 写。设备一面必有，主机一面可空，是一种服务的提供者。 |
| 加一种服务的提供者 | 主机上 `ctx.svc.provide`；设备上 `ctx.services.offer` |
| 加一种持久状态 | 加一种记录种类，再加一个投影 |
| 给一个应用写界面 | 应用的包两面：模型在 `src/`，经 `ctx.views.show` 交出；界面插件在 `src/client/`，登记进 `main`；在 `packages/bundle-page/src/modules.ts` 加一行（`packages/ui/README.md`） |
| 画外壳或核心插件的一页 | React 组件，登记进 `main`（外壳的页键是 `shell.<名>`），数据走源；外壳的页放进 `packages/client/` 里它的包。不再手写 DOM |
| 给每个组件一样东西（读法或动作） | 标准钩子：`ctx.slots.provideRoot`，类型并进 dsh 的 `GlobalStandardProps`（`packages/ui/src/dsh.ts`、`standard.ts`） |
| 给一页一个地址 | `ctx.layout.page(…)`，写在这一页的插件里（`packages/client/ui-layout`） |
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
| 换一种存本机记录的办法 | 挂 `store/db` 能力事件，给出一个 `RecordDb`；它的 `putAll` 把一批的头和内容一次存下，全存或全不存 |
| 没有身份的人要写记录时问他新建身份或登录 | 挂 `store/no-identity` 能力事件，回一个问过以后才结束的 promise；写照样被拒（负责人 2026-11-20：「改成需要時才問」） |
| 设备留着本人的恢复密钥（身份不在目录里时自己重新注册） | 挂 `registration/recovery-key` 能力事件，回这把钥匙；建这个身份的那台设备的钥匙库答：它一直留着恢复密钥，存好、核对过以后也留（负责人 2026-11-21：用户会忘）（`packages/client/ui-identity/src/wire.ts`） |
| 有一阵主机什么都不会收（按住队列） | 挂 `sync/held` 能力事件，回一个词；变了发 `sync/go` |
| 只有主机收下才算数的记录 | 写入时带 `confirmed` |
| 让页面跟着记录变 | 模型 `ctx.store.watch`（一批记录叫一次），读本机、折成源；交数据树的应用用 `definePage`，它已经这样做 |

## 现状

| 部分 | 状态 |
|---|---|
| React 层（`packages/ui`，zumind 0144） | 已有：dsh（0.2.2-rc.5）的插槽注册表、渲染器、存储接在 pol 的 Cordis 上，由 `ui-renderer` 一行挂在根上（`ctx.slots`、`ctx.uiRenderer`），类型用 dsh 自己的；`lockdown()` 之后 React 19 能跑，开发版和构建版都在浏览器里试过。模型成为服务（`ctx.views.show` → `model.<应用>`）、界面插件的行由名册加、根上的 `main` 和 `shell.overlay`、标准钩子（`provideRoot`）、`ctx.names`、`check:ui` 和它的豁免表已有（P0b）。外壳的页、核心插件、工坊里除健康以外的 14 个应用照 dsh 式写；健康先不动（负责人 2026-11-20），外壳给它的旧办法收在 `legacy-health`，豁免表只剩它和两条长期例外（启动的配置、落地页）。`locale` 一行装了 dsh 的语言面，页面换语言时树不卸，健康的旧视图还是卸了重画；dsh 的基础部件和停靠布局没有接；`ui-kit`、`ui-theme`、`ui-layout` 已有（P1a）；P1b 起整页是一棵 React 树：`ui-layout` 占 `root`，`ui-city` 是会话作用域，外壳的页搬进 `ui-identity`、`ui-desk`、`ui-notes`、`ui-city`，经过渡组件挂进 `main`；P2 照 dsh 式重写，外壳的页不再手写 DOM；P6 拆掉了迁移时的过渡代码（旧视图的通用宿主和 `os` 的其余成员、拼 HTML 的弹纸、`DomPage`、内核画 DOM 的 `renderView`）；这一层的行在组合包 `pol-page` 里 |
| 工坊应用（`market/`、`packages/app-kit`） | 已有：随 pol 来的 15 个应用，除健康以外都是两面（对象层交模型 `model.<应用>`，界面插件 `./client` 登记进 `main`）；别人发布的应用交数据树（`definePage`、`ui.ts` 的部件，`TreeView` 画）；桌面图标、`ctx.city`、`ctx.clock`、`ctx.random`、`ctx.store.remove`、工具包、打包与隔间检查（`npm run check:market`）、工坊直接列出随 pol 来的应用。在等的能力见「能力的先后顺序」 |
| `vendor/cordis`（核心） | 已有 |
| 设备的服务表、变量库、连主机 | 已有（`packages/device`） |
| 设备的出口、本机记录库、同步（`ctx.link`、`ctx.store`、`ctx.sync`） | 已有：本机优先，记录存 IndexedDB；城的公共数据和别的集合一样按圈读、比差别（「城的公共数据」，0158）；文件由 `ctx.files` 另外排队上传（「文件」）；一台设备只和一台主机对齐 |
| 主机的服务注册表 | 已有（`packages/host` 的 `SvcRegistry`） |
| 城的服务（ai、stt、art、link、shot、geo、feed、sola） | 已有主机一面（`packages/host/src/plugins/`，「城的服务」）；默认关，由城的 patch 打开。设备一面已有：隔间里的应用经 `svc.<名>` 调，调用带本人的认证声明（「应用怎样调一种服务」）。工坊从代码读出 `optional` 里的服务，城没有时照样让装 |
| 装载器、启动器、组合包、profile | 已有（`vendor/cordis-loader`，V1–V3；`packages/boot`；`packages/bundle-*`；`apps/cli`）；主机、设备两个 profile 都经它启动 |
| 应用插件的隔间与门面（0132） | 已有（`@pol/boot/sandbox`）；设备页面启动时先 `hardenPage()`。别人发布的插件包要等工坊才进隔间 |
| 签名服务与按行授权（0132） | 已有（`KeyService`、`grantOf`、`ConfirmService`）；只有 `cap/grant` 每次要本人确认；`city/role`、`app/listing`、`app/withdrawal` 不弹确认框，后果重的几步由应用在页面里多问一次（0142）；确认框的标题和条目按记录种类登记（`ctx.keys.describe`，只有启动组的插件能登记，0137），从正在签的记录和内容读出，调用方不能给；没登记的种类显示内核的固定句；底下仍写明是哪个插件、哪种记录 |
| 主机按插件拆开、`ctx.http` | 已有（第 3 步）：`http`、`did`、`auth`、`records`、`sync`、`blobs`、`cities`、`svc` 各是一行，各自把接口挂到 `ctx.http`；城的治理链在 `records/check` 能力事件上判。`cities` 行的配置里，`name` 是运营者给还没有名字的城起的名字：城签一条 `pol/city` 记录（键 `card`，内容 `{ name, about?, logo?, admit?, listed?, asked? }`，签给自己），所以起名在城自己的记录里，有时间，跟着城的记录走；城有了名字以后配置里的 `name` 不再改它。改城的名片（名字、简介、标志）是协调者在大使馆里做的：在任协调者签一条 `pol/card` 写给城，写要改的几项，主机核对他在任（不在任的在 `records/check` 拒收），城再签一条 `pol/city`，`asked` 记下采用的那条 `pol/card` 的时间，早于它写的不再采用。入城方式（`admit`：`open` 申请就准入，`manual` 等协调者）也在名片上：配置里的 `admit` 只在名片没写时签上去，之后协调者在大使馆的「入城」里改；改成 `open` 时，正在等的申请一并准入。城默认公开（列进城的索引，0153）：协调者在大使馆「城的资料」里取消公开，名片记 `listed: false`；再公开时去掉这一项，不写 `true`。`pol-city` 回 `{ did, name, about?, listed }`，取自这条记录（`about` 只在名片有简介时给，`listed` 只在名片记了 `listed: false` 时是 false），页面先照它显示，设备起来以后再读记录、核对城的签名，以记录为准，`appoint` 是城要任命为协调者的人，每人一次（0141）；`ctx.cities.put(类型, 键, 内容)` 以城签一条写给城的非治理记录（替换这个路径上城以前签的），给主机替城做的活用（Social Layer 的自动收入）；`ctx.cities.terms(城)` 是谁在什么时候担任什么职位（`officeTerms`），按一条记录签的那一刻判职位时用 |
| 设备启动、`ctx.data`、`ctx.apps`、投影 | 设备启动已有：页面先 `hardenPage()`，再用模块表起 `device` profile；`ctx.data`（按空间加密，健康组 `isolate`）、`ctx.views` 与安全渲染器、`ctx.confirm`（顶层对话框）已有。`ctx.apps`（名册）和投影未做：要等工坊 |
| 第一个应用 | 已有：「服务」（`packages/app-services`），经插槽画在设置页 |
| 工坊与出品 | 已有：工坊（`packages/app-workshop`，模型 `model.workshop`，界面 `@pol/app-workshop/client`）只读；出品（`packages/app-push`：对象层提供模型 `model.push`，界面插件 `./client` 登记进 `main`，地址 `/push`）发布、发新版本、撤下；桌面上没有它的格子，本城居民从工坊顶栏的「发布应用」进（V0.2 的位置） |
| 城的索引（`packages/city-index`，zumind 0153） | 已有：读目录的 `/export`、到城的网站核对、按名字和网址搜（`/cities`）；预览上开着。正式目录旁边还没有跑 |
| 从 V0.2 升级（`packages/upgrade`，zumind 0134） | 已有：主机一面（封存、名册、准入、恢复角色、一个旧身份只收一个 DID 的连接）和设备的对象层：认出旧身份（钥匙库 `old.ts`、旧版恢复密钥 `oldKey.ts`）、查重（`continuity.ts`）、服务 `ctx.upgrade`、步骤表（`model.ts`：源加动作，表存在 `ctx.data`，断网停住、联网接着）。设备替本人签入城申请（`city/role`），断网时不留、联网后自己签。界面是这个包自己的界面插件（`packages/upgrade/src/client/`，`@pol/upgrade/client`，`pol-page` 的行 `upgrade-ui`）：服务把步骤表和可接续的旧身份做成一份「源加动作」（`guide.ts`），由自己名为 `upgrade` 的小插件提供成服务 `model.upgrade`，界面插件把它登记进 `main`，外壳在 `/upgrade`、`/upgrade/key` 画它，桌面（没有身份、钥匙库里有旧身份时）和登录页的「我有旧版的恢复密钥」通到这里，卸掉这一行三处一起消失。身份这一侧由 `ui-identity` 交给步骤表（`packages/client/ui-identity/src/wire.ts`）。细节见 `packages/upgrade/README.md` |
| 检查脚本 | 已有：`scripts/check-entrypoints.ts`（只经 profile 启动），接进 `npm run verify` |
| 目录照 dsh：`apps/` 只放载体 | 已有：`apps/cli`、`apps/web` |
| 包按组分目录 | 包数超过 12 个时再做（第 7 步） |
