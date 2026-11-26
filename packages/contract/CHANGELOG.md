# @pol/contract

这个包自己管版本（semver），和别的包无关。

## 0.1.34 — 2026-11-27

- 新服务说明 `svc/switch.ts`（服务名 `switch`，zumind 0182）：`list` 回运营者交给城开关的行（`id`、`on`，跟着协调者选的时还有 `by`、`at`），`set { id, on }` 开关一行，没交出的行回 `fixed`。记录类型常量 `SWITCH_TYPE`（`pol/svc`）。`CityServices`、`AppServices` 各加 `svc.switch`。
- `AppContext` 加可选的 `on("services/changed", 听者)`：设备的服务表多了、少了或换了一项服务时告诉应用，应用卸下时停听。只加不改。

## 0.1.33 — 2026-11-27

- `@pol/contract/routes` 新增 `homeTitle(名称, 副标题)`：城的首页标题，有副标题时是「名称 · 副标题」，和别的标题同一个间隔写法（zumind 0180）。主机填头部、版面和大使馆的预览都用它。

## 0.1.32 — 2026-11-26

- 新增 `@pol/contract/logo`（zumind 0180）：`iconTypeOf(logo)` 判断城的名片上的标志（`data:` 地址）能不能当网站的小图标：PNG 或 JPEG、正方形、边长至少 8（`ICON_MIN`）才算，WebP 和别的形状不算；`iconType(媒体类型, 字节)`、`pictureSize`（从 PNG 的 IHDR、JPEG 的帧头读宽高）、`base64Bytes` 是它用到的纯函数。主机填头部和大使馆的搜索结果预览共用它。

## 0.1.31 — 2026-11-26

- 社交发布服务（`bsky`、`farcaster`、`x`、`ins`）的说明加两个调用，旧调用不变（zumind 0179）：`keys` 回这个平台的应用要的几项密钥各自配了没有、来自哪里（`city` 协调者配的、`host` 主机环境变量、空），从不回密钥；`key { name, key }` 配一项，空的回到主机的。都只给协调者。

## 0.1.30 — 2026-11-26

- 新增 `@pol/contract/pod`：定义一账户一 Pod 存储命名与隔离契约（`podScope`、`podFsDbName`、`readPodAnchor`、`writePodAnchor`、`onPodAccountPurge`、`purgePodStorage`、`broadcastPodAccountChange`、`watchPodAccountChanges`）、漫游城邦 CRDT 合并原语（`mergePodPlaceChoices`）以及应用与公共域中间层守卫纯函数（`scopePodQuery`、`checkPodWriteTarget`、`scopePodUnitId`、`encodePodDataKey`、`filterPodDataItems`）和 `PodKernelBridge` 接口。

## 0.1.29 — 2026-11-26

- 社交发布服务的说明加可选字段，旧调用不变：各调用的 `owner`（`me` 或 `city`）和 `account`；`state` 回 `accounts`（本人的账号，加上本人能用的城的账号）；`publish` 回 `error`（连帖停在中间）；`queue` 的任务多了 `account`、`owner`、`handle`、`items`、`posts`、`attempts`，状态多了 `partial`；`logout`、`unschedule` 可以指明账号。

## 0.1.28 — 2026-11-25

- `APP_ART` 加 `p-health`。

## 0.1.27 — 2026-11-25

- `Listing` 扩展可选预编译目录元数据字段（`codeUrl`、`types`、`fills`、`hasTile`），并在 `@pol/contract/market` 导出 `optionalOf`。

## 0.1.26 — 2026-11-25

- 新增回声多渠道外部检索与链接核验服务契约 `src/svc/echo.ts`（`state`、`key`、`caps`、`inspect`、`revisit`、`start`、`job`、`stop`），在 `CityServices` / `AppServices` 中登记 `svc.echo`，并将 `echo` 加入 `V02_DEFAULTS` 全员默认应用。

## 0.1.25 — 2026-11-25

- `SHIPPED_APPS` 登记新增工坊应用 `"podcast"`（播客）与 `"podcast-r2"`（播客 R2 托管），支持 `/podcast` 未安装时原地按需直开。

## 0.1.24 — 2026-11-25

- `routes` 新增城内唯一短名清单接口 `KnownListing` 与 `leadOf` 可选目录匹配，使本城工坊中居民发布的唯一短名应用未安装时也走 `kind: "app"` 原地按需直开。

## 0.1.23 — 2026-11-25

- `SOCIAL_PLATFORMS` 排序调整为 `["x", "ins", "bsky", "farcaster"]`，在服务表与创作端全面前置 X 与 Instagram。

## 0.1.22 — 2026-11-25

- `routes` 新增 `SHIPPED_APPS`（涵盖随 `pol` 发布的 `spaces` 与 `post`），使未安装时打开 `/spaces`、`/post` 或 `/app/<ID>` 可走原地按需加载；`V02_DEFAULTS` 同步纳入默认安装的 `"spaces"`。

## 0.1.21 — 2026-11-25

- `svc/social` 的 `auth` 新增可选 `returnTo`（支持从 `/post` 发起 OAuth 回调后直接跳回原页面），`login` 新增可选 `apiKey`（支持创作者自备 Farcaster Neynar API 密钥）。

## 0.1.20 — 2026-11-25

- 市场契约新增城邦首页显示记录 `DESK_TYPE`（`app/desk`），`marketOf` 产出 `deskShown` 与 `deskHidden` 供工坊和桌面按城邦设置覆盖应用默认的首页显隐。

## 0.1.19 — 2026-11-25

- `ProjectionState` 新增可选 `syncing` 标记，用于区分本机记录已折叠就绪与首次主机同步仍在后台进行的状态。

## 0.1.18 — 2026-11-25

- 新增多平台社交发布与回复服务契约 `src/svc/social.ts`（`bsky`、`farcaster`、`x`、`ins` 四项服务描述与统一调用形状），并在 `CityServices` / `AppServices` 中登记对应类型。

## 0.1.17 — 2026-11-25

- `routes` 新增按需直开页面键 `OPENING_PAGE`（`workshop.opening`）；未安装的 `/app/<ID>/子路径` 深度链接不再丢弃子路径强跳工坊详情页，改为返回带 `id` 的 `Lead`（`kind: "app"`）原地保留完整地址。

## 0.1.16 — 2026-11-24

- 从 `AppStore` 接口移除 `watch`，与 `RecordClient[appSurface]` 一致，禁止隔间内应用直接订阅记录库。

## 0.1.15 — 2026-11-24

- 移除未再使用的 `feed` 播客订阅服务契约（`src/svc/feed.ts` 与 `CityServices` / `AppServices` 中的 `svc.feed`）。

## 0.1.13 — 2026-11-24

## 0.1.14 — 2026-11-24

- 修复投影核心 `latest()`、`sliceUnit()`、`allUnit()` 在 `at` 相同时按 base32 字符串比 CID 的偏差，改为按二进制 CID 逐字节比较（`Cid.compare`），与 `zu/specs/record.md` 及主机排序一致；新增并导出 `compareCid` 帮手函数及回归测试。

## 0.1.13 — 2026-11-24

- `readPlaces` 在键名为空（未登录访客视角）时直接返回空列表，不读写本地存储。

## 0.1.12 — 2026-11-24

- `ProjectionSource` 新增 `settled()`，并从 `AppProjections` 移除旧的 `define` / `value` / `refresh` 接口。

## 0.1.11 — 2026-11-24

- 移除 `market`、`projection`、`source` 中的存量 `as unknown` 强转，明确 `Unit.view` 签名与快照长度守卫。

## 0.1.10 — 2026-11-24

- 为投影单元补 `settleMs` 防抖、`localOnly` 本机只读选项与 `allUnit` 全记录折叠单元。

## 0.1.9 — 2026-11-24

- 新增通用切片投影单元助手 `sliceUnit`、在 `ProjectionSource` 增加 `dispose()`，并将 `"projections"` 加入 `PAGE_SERVICES`。

## 0.1.8 — 2026-11-24

- 在 `AppCity`、`AppClock`、`AppServices` 中声明响应式源 `city.source`、`clock.day` 与 `AppProjections.register`。

## 0.1.7 — 2026-11-24

- `@pol/contract/source` 新增派生源组合子 `derive`（按输入引用记忆、懒订阅）。
- 新增 `@pol/contract/projection`：投影单元接口 `Unit`、`ProjectionSource`、`Paths`、`EMPTY_PATHS`、`latest`、`entriesOf`、`recordMatches` 与顺序无关性测试助手 `checkUnit`。

## 0.1.6 — 2026-11-24

- 从设备内核搬入 `stepOf` 到 `@pol/contract/link`；行为不变。

## 0.1.5 — 2026-11-24

- 页面地址、路由匹配与历史记录纯函数和常量（`routes`、`addresses`、`back`、`APP_PAGE`、`MISSING_PAGE`）从 `@pol/ui-layout` 搬进 `@pol/contract/routes`，行为不变。

## 0.1.4 — 2026-11-24

- 设备内核里各方共用的纯函数与常量原样搬进契约包，行为不变：`shortName`（`@pol/contract/names`）、城的名片和治理链纯读法 `CITY_CARD_KEY` / `CITY_CARD_TYPE` / `City` / `readCity` / `readCityName`（`@pol/contract/city`）、工坊清单和常量函数（`@pol/contract/market`）、自加密钥匙和 `identityOf`（`@pol/contract/identity`）、多城路径与目录查询纯函数（`@pol/contract/places`）。

## 0.1.3 — 2026-11-22

- 应用在隔间里拿到的服务的样子（`AppServices`、`AppContext`、`Grants`、`CityServices` 等，原来在应用工具包的 `context.ts`）搬来（`@pol/contract/app`）；原来写成「设备内核某个类的几个方法」，现在每个服务写明自己的样子（`AppStore`、`AppCity`、`AppFiles`……），内核的类照它实现，两边分不开。连同它们用到的类型从内核搬来：记录（`@pol/contract/records`）、城（`city`）、文件（`files`）、同网（`near`）、`NextStep`（`link`）、`SlotComponent`（`view`）。行为不变。

## 0.1.2 — 2026-11-22

- 随 pol 来的八种城的服务（ai、art、feed、geo、link、shot、sola、stt）的说明从主机搬来（`@pol/contract/svc/<名>`），连同有钥匙的服务共有的 `state`、`key` 两个调用（`@pol/contract/svc/keyed`）和说明里用到的字段形状，原样搬，行为不变：主机照它提供，应用照它调。

## 0.1.1 — 2026-11-22

- 源和模型（`Source`、`Cell`、`cell`、`isSource`、`isModel`、`Model`、`Tile`）和拒绝的句子（`refusal`、`notYet`、`malformed`、`NOT_YET` 等）从应用工具包搬来（`@pol/contract/source`、`@pol/contract/refusal`），原样搬，行为不变。

## 0.1.0 — 2026-11-22

- 新包：契约。各方共用、不归哪个插件的类型和纯函数放在这里，它只引用底座（`@pol/zu`）。第一样从设备内核搬来：数据树（应用交给页面的那棵树）的类型、检查（`checkView`）、图标、二维码、徽记的图形函数和翻页的算法（`@pol/device/view` → `@pol/contract/view`），原样搬，行为不变。
