# @pol/device

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.3.13 — 2026-11-19

- 同网：页面离开（刷新、换地址、关掉）时用 beacon 当场说一声 bye。以前离开时发的请求会被浏览器掐断，别人那边要等主机 30 秒才把旧的端点去掉，这段时间里同一个人列两次（在预览站上用两台设备试出来的）。

## 0.3.12 — 2026-11-19

- 新服务 `ctx.near`（`near.ts`，行 `near`，about 是 V0.2 的「同网」）：附近开着同一页的设备互相看得见，东西端到端加密地递过去，照 V0.2 的 near 服务搬来。`open(role, { topic, onPeers, onGot })` 给一个会话：`place({ code, cell })`、`send(端点, 字节, onState?)`（回 `direct` 或 `relay`）、`close()`。
- 打开时先以本人签一张名片（`near/card`：`key` 是这次的端点，`to` 是本城，`body` 是 `{ endpoint, role, topic, name }`，名字取本人在本城最新一张 `site/card` 上的），`POST /.well-known/pol-near` 交给本城主机，再起 iroh 端点（中继在本城的 `<origin>/relay`）：中继只放行名片挂着的端点。名片不进记录库；用的是这一行自己的授权 `keys.types: ["near/card"]`。
- 一直向主机问谁在（`GET /.well-known/pol-near?me=…&v=…`，长轮询，失败后 1.5 秒再问）；主机说 `here: false` 就再交一次名片。每张别人的名片在本机再验一遍才列出：签名对得上签名人的 DID 文档、是本城的、十分钟内的、端点和正文对得上、同一个话题、不是自己。名片用到五分钟时重签一张再交，页面开得久也不过期。
- 递东西前先试 WebRTC 直连（不问 STUN，经主机的信箱交换 offer、answer、ice），等 2.5 秒不通就走中继；只递给列着的人，只收列着的人递来的。
- 授权：调用方那一行的 `intercept.near.topics`，在 `open` 里判；没有授权抛 `NearError`（`deny`）。会话在打开它的应用卸下时关，服务停时全部关，关时告诉主机 `bye`。
- iroh 的模块第一次 `open` 时才载入（配置 `module`，默认页面的 `/near/near.js`）；能力事件 `near/module` 可以换一个（测试用）。可调的值：`directMs`、`retryMs`、`pollMs`。

## 0.3.11 — 2026-11-19

- `marketOf`：默认安装、下架，按城和在任协调者说过的**最新一句**算。以前只要有人说过「是」就一直是：城在升级时设的默认安装，协调者在工坊里点「取消预设安装」不起作用；一位协调者下架、另一位恢复，也恢复不了。
- `Market` 多了 `notDefault`：城说过「不是默认安装」的应用，随 pol 发布的默认应用照这个让开。

## 0.3.10 — 2026-11-19

- `ctx.apps.carry(装着的, 卸掉的)`：升级把这个人在 V0.2 里自己装、自己卸的应用交给名册。装着的等工坊下一次读到它的上架记录就装上（和默认安装一样，要什么给什么）；卸掉的不当默认再装回来，已经作为默认装上的再卸掉。只交一次，之后装卸由本人。新事件 `apps/carried`。

## 0.3.9 — 2026-11-19

- 装着的应用跟发布者的新版本，要看本人同意过的盖不盖得住新版本要的：签的记录种类、本机数据、文件类型（`files` 认 `image/*`、`*/*`）、城的服务，样样都在同意过的里面（要得一样或更少）才自动换，换了还是本人同意过的那份授权。新版本多要了，装着的那一版照常跑，不弹框，不在启动时问（0142）；`ctx.apps.list()` 里这个应用的 `waiting` 写着新版本号和只多要的那些（`grants`、`services`），本人在工坊点「同意并更新」时 `ctx.apps.update(id)` 用新版本要的授权换上。城的默认安装照旧跟着新版本要的授权换（「要什么给什么」）。新函数 `grantsCover`、`grantsBeyond`、`servicesBeyond`（`covers.ts`）。
- 名册里每个应用多记一项 `services`：同意时这一版用到的城的服务。之前装的没有这一项，跟新版本时不因服务停下，换上以后记下。
- 本人关掉的应用跟新版本以后还是关着，不再被换版本打开。

## 0.3.7 — 2026-11-19

- 应用能调城的服务：服务表提供的 `svc.<名>` 只把 `call` 列进 `appSurface`，隔间里的应用看不到来源和说明。
- `HostLink` 在本人已知时，读 `zu-svc` 的列表和每一次调用都带认证声明（specs/auth.md），由 `ctx.keys.authorize` 以本人的钥匙签，不弹框，不进签名日志，每次一份新的（规范：一份声明只用于一次请求）。列表在启动时（不等）、本人登录时、连接回来时、调用回 `none` 时重读，两次读不会同时跑。
- 调用失败抛 `ServiceError`（`LinkError` 的子类，带 `word`、`err`、`step`、`message`、`detail`、`service`、`call`）：主机回 401 是 `auth`，连不上是 `offline`，连接「不通」时立刻失败。

- 身份解开时（`keys/loaded`）告诉所有 `ctx.store.watch` 的订阅者：应用启动在先、身份解开在后，应用第一次读到的「本人」是空的，现在会再读一遍。

## 0.3.6 — 2026-11-19

- `ctx.data` 存的东西下次打开还在：封好的条目和这个空间的钥匙放进 IndexedDB（`data-db.ts`），钥匙是浏览器自己的对象，取不出来。没有 IndexedDB 的地方（测试、Node）还是内存。
- `ctx.data.remove(type, key)`。

## 0.3.5 — 2026-11-19

- 新服务 `ctx.files`（`files.ts`，行 `files`）：应用的图片、声音和别的文件。`put(bytes, type)` 先存本机（浏览器里是 IndexedDB `pol-files`，测试里在内存），不等网络就回答 `{ cid, size, type, ref }`；`ref` 是记录里写的文件引用。文件排队送本城（`PUT /.well-known/zu-blob/<cid>`），主机回 403（还没有记录引用它）时等本人的记录送到再送；断网、关页面都不丢，下次打开接着送。`read(cid)` 先读本机，没有就按 CID 向主机取（`rasl`），核对后存下。`state(cid)`：`pending`、`sent`、`refused`、`absent`。`watch(changed)`。
- 授权写在行的 `intercept.files.write`：媒体类型的列表，如 `image/png`、`image/*`。读不要授权。拒绝抛 `FileError`，词是 `deny`（没授权）、`big`（超过 `maxBytes`，默认 50 MB）、`bad`（不是字节或不是媒体类型）。
- 只给内核的：`show(cid, type)` 给 `<img>`、`<audio>` 用的地址（本机字节做的 object URL，同一文件共用，最后一个 `release` 时收回）；`pending()`、`refused()`、`retry(cid)`。新的事件 `files/db`（能力事件，换存法）、`files/changed`（运行事件）。

## 0.3.4 — 2026-11-19

- `ctx.slots.show`：一个应用可以交几个视图，每个名字交一次（自己的整页，和放进别的视图留的位置里的）。

## 0.3.3 — 2026-11-19

- `ctx.slots.show(视图名, api)`：应用把一个随 pol 来的视图要读的、要做的交出来，应用卸了就收回。一个应用交一个。`ctx.slots.shown()` 给内核看交了哪些。页面不画这类视图时，应用自己的 `app.page` 照旧（zumind 0144）。

## 0.3.2 — 2026-11-19

- 新增运行事件 `apps/changed`：应用名册变了（装了、卸了，或者一个应用换了名字、版本或图）。

## 0.3.1 — 2026-11-19

- 应用清单的 `icon` 可以是城里的一张图（`APP_ART`，名字以 `p-` 开头，V0.2 的 24 张）；`isPicture(icon)` 判断。视图的 `icon` 标签认 `p-` 的名字。
- `ctx.apps.follow`：清单的代码没变、只是名字、版本或图换了时，装着的应用换上新的名字和图，不重新装载。
- `ctx.sync.status()` 多一项 `first`：有集合第一次在读时，说读到了几个、一共几个；离线时没有。

## 0.3.0 — 2026-11-18

- `readCityName(store, city)`：从城签的 `pol/city` 记录读城的名字，签名在本机核对。

## 0.2.4 — 2026-11-18

- 新增 `ctx.link`（`LinkService`，行 `link`）：设备到本城主机的唯一出口。每个请求有时限；失败归成一个词和一个「下一步」（等一下、再看一眼、要你做、不行、坏了）；可以重复的请求在时限内自己重试，间隔加倍并带随机量；连续失败满 `downAfterMs` 后进入「不通」（到时间就算，不等下一次失败），此后请求立刻失败，只留一个探测在问，主机回来时自己恢复。`link/fetch` 能力事件可以换一种走法，`link/state` 事件报告状态变化。
- `ctx.store` 改成本机优先：查询从本机存着的记录回答，不再每次问主机，也不会因为连不上而失败；写入先签名、存本机，再送主机。记录存在 IndexedDB（没有 IndexedDB 的地方存在内存），同一台设备的几个页面互相通知。来自主机的记录到达时核对一次，本机存着的不再重复核对。配置去掉 `origin`，新增 `keep`、`name`。
- 新增 `ctx.sync`（`SyncService`，行 `sync`）：把本机的记录和主机对齐。一个集合第一次用查询读全，以后用 `zu-diff` 比差别、按 CID 取缺的；`zu-live` 的事件提醒去比，流打开和断过以后各比一次。本机写的记录排队送出，主机回 `ok` 出队，回 `busy` 或连不上就留着，回别的词就标成没收下，列给本人看（`status()`、`retry()`、`forget()`）。
- `ctx.store` 新增 `watch`（应用可调）：一个查询的回答可能变了就通知，这就是架构里的「记录的实时订阅」。读到的记录带 `pending`，表示写在本机、主机还没收下。
- 写入新增 `confirmed`：只有主机收下才算数的记录（先到先得的名字、主机排先后的链）等主机的回答，连不上就失败；管城记录（`city/role`）一律如此。
- `RecordError` 的 `message` 改成给人看的中文句子，新增 `step` 和 `detail`；主机的词仍在 `word`。
- 签记录照 specs/record.md：`prev` 自动列出这个路径上现有的记录（更新和撤掉都是；撤掉时主机因此丢掉那些正文），`at` 不低于时钟、大于 `prev` 里的、大于同一把钥匙以前签过的；管城记录的时钟取本机和主机里较晚的（`ctx.link.hostNow()`，读主机回答的 `Date`）。之前这两条都没有做。
- 收记录照 specs/record.md：`at` 超前本机时钟 5 分钟以上的记录留着、照样参加比较，但不回答查询；一条记录被撤掉以后，它的正文再到也不留。
- 同步照规范补齐：查询的回答没带正文时按 CID 取；按 CID 取内容不带凭证；主机不肯比的集合、不肯盯的条件（400）不再反复问；流太久没有动静就重开；主机回 `stale` 时先把这个集合和主机对齐，再让写入失败。
- `HostLink` 的请求改走 `ctx.link`；`ctx.city` 和投影在记录变化时自己重算，`ctx.city.refresh()` 先和主机对齐再算。

## 0.2.3 — 2026-11-18

- 新增 `ctx.city`（`CityService`）：应用看城的唯一窗口，给出在哪座城、本人是不是居民、任什么职、谁任什么职；应用不自己折叠治理链。
- 新增 `ctx.random`（`RandomService`）：隔间里没有随机数，要做密文的应用（邀请）在这里取字节。
- 新增 `ctx.clock`（`ClockService`）：隔间里没有时钟，应用在这里问时间和时区。
- `ctx.store` 新增 `remove`：撤掉本人在一个路径上的记录（签一条没有正文的记录头），应用可调。
- 插槽新增 `drawOne`（内核用）：只画一个应用放进插槽的界面，给应用自己的页面用。
- 界面新增 `select`、`option` 两个标签，输入框新增 `date`、`time`、`datetime-local` 三种类型。

## 0.2.2 — 2026-11-18

- 每个内核服务有 `about`（名字、一句说明、版本）；版本读自 package.json。
- apps：`shipped()` 的每一行带名字、说明、版本、页面地址和用到的服务。

## 0.2.1 — 2026-11-18

- 确认框的文字按记录种类登记（zumind 0137）：`keys.describe(种类, 读法)`，只有启动组的插件能登记；确认框从正在签的记录和内容读出标题和条目。
- `keys.sign(记录, 内容)`：给了内容就核对它是记录指向的那一份。
- 不兼容：`store.write` 和 `keys.sign` 不再收 prompt。
- apps：`shipped()` 列出随 pol 发布的行（内核服务和启动组的应用），给工坊「已装」用。

## 0.2.0 — 2026-11-18

- market：app/withdrawal（撤下，ok: false 放回）、withdrawnOf、withdrawalBody；Market 多了 withdrawn。
- market：listing 可带 notes（更新说明），旧记录不变；SHORT_NAME 导出。
- market：manifestOf 在隔间里求值代码包，读出 inject 里的 svc.* 和导出的 grants；recordAccess、publishedBy、codeCid。
- 渲染器：<input type="file"> 的 accept 与 onFile，应用只拿到文件名、大小和文本。
- 确认框：store.write 和 keys.sign 可带 prompt（标题、条目、确认按钮的字），确认框照它画，底下写明插件和记录种类。

## 0.1.0 — 2026-11-18

- 第一个独立版本。设备内核：store、projections、apps（应用名册）、slots、渲染器（icon、qr、sigil、vars、pager）、确认框。
