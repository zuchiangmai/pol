# @pol/app-kit

## 0.1.122 — 2026-11-27

- 记录类型表 `POL_TYPES` 加 `pol/svc`：协调者开关主机服务的选择，城签，键是行 id，内容 `{ on, by }`（zumind 0182）。
- `testing.ts`：测试设备的 ctx 有 `on("services/changed")`；`serve(name, …)` 给、收一项服务时照真机的服务表告诉应用。

## 0.1.121 — 2026-11-26

- 移除 `defineApp`，补齐无序列化引用保持工具 `sameData`、`keepSame`、`keepFields`、`dayBounds`（`src/keep.ts`）与隔间安全的本机折叠就绪函数 `localReady`；`testing.ts` 的 `hangHost` 对齐真机挂起 `initialSync`（`status.syncing: true`）并支持 `cityLoaded: false`。

## 0.1.120 — 2026-11-26

- 新增声明式投影应用模具 `defineApp`（纯同步 `derive` 与自动顶层结构共享引用保稳 `keepUnchanged`）；将 `@pol/app-kit/tree` 的 `definePage` 收口至统一纯投影驱动路径（移除命令式 `load` 循环与全库通配监听）；测试设备 `start` 新增 `hangHost` 死主机挂起模拟、`activeUnits()` 与 `dispose()` 纤程卸载校验。

## 0.1.119 — 2026-11-26

- `kinds/v02` 的 `v02.with` 在作者先于活动主办人升级、重签记录因目标未升级而标记 `v02.cut`（如 `cut: ["event"]`）省略引用字段时，自动继承城邦 V0.2 读本原有的关联引用并跟随 `here` 指向；`archiveFilesFromHeld` 同步补齐 `v02.with(FileMaterials)` 与 `event` 引用追踪。

## 0.1.118 — 2026-11-25

- `kinds/events` 为 `ev/event` 新增可选布尔字段 `live`，用于显式开启活动现场功能（默认关闭）。

## 0.1.117 — 2026-11-25

- `kinds/events` 放开策展对旧版迁移活动（`archived`）执行 `ev/trash` 删除与恢复，`calendarFromHeld` 与 `readCalendar` 将 `ev/trash` 经由 `v02.with` 跟随到作者升级后的新记录。

## 0.1.116 — 2026-11-25

- `kinds/events` 为 `ev/event` 新增向后兼容的可选字段 `link`（独立会议链接）、`allDay`（全天活动标记）与 `series`（重复系列标识）。

## 0.1.115 — 2026-11-25

- `kinds/spaces` 新增 `SpacePlaces` 与 `placeSpaceKey`，`foldSpaces` 自动纳入城市既有的 `ev/places` 常用地点（未被 `space/item` 覆盖或停用时），编辑或删除时沿同一键平滑接管。

## 0.1.114 — 2026-11-25

- `kinds` 新增共用空间记录（`space/item`、`space/hold`、`space/review`）与顺序无关折叠 `foldSpaces`、`spaceConflict`；`ev/event` 可选记录 `space` 键。

## 0.1.113 — 2026-11-25

- `types.ts` 登记 `app/desk` 城邦首页显示记录类型。

## 0.1.112 — 2026-11-24

- 测试设备 `seed` 与写入支持传入 `prev`，供治理链测试直接在记录头中携带前驱 CID。

## 0.1.112 — 2026-11-24

- 测试设备 `testing.ts` 同步移除 `store.watch`，与 `AppStore` 对齐。

## 0.1.111 — 2026-11-24

- `pod/show`、`pod/episode` 的注释不再提已移除的主机 `feed` 服务。

## 0.1.110 — 2026-11-24

- `kinds/events.ts` 与 `kinds/v02.ts` 在 `at` 相同时改用 `compareCid` 按二进制 CID 逐字节决胜，与 `zu/specs/record.md` 对齐。

## 0.1.109 — 2026-11-24

- 补齐 `./kinds`、`./projection`、`./tree` 子路径导出，明确领域共享记录模型、投影单元与数据树页面的边界。

## 0.1.108 — 2026-11-24

- 新增同步纯折叠工具 `parseHeld`、`v02FromHeld`、`calendarFromHeld`、`archiveFromHeld` 与 `archiveFilesFromHeld`，供各应用投影单元直接折叠。

## 0.1.107 — 2026-11-24

- `definePage` 改经 `ctx.projections.register` 监听记录变化（移除直接 `store.watch`），同步更新 `testing.ts` 实现 `settled()` 并移除旧投影桩。

## 0.1.106 — 2026-11-24

- 清理测试文件中未使用的导入与辅助函数以消除 Biome 警告。

## 0.1.105 — 2026-11-24

- 测试设备 `TestDevice` 改用单调有序的 base-26 合成 CID 与测试映射规整器，保持 `reading()` 记录顺序与引用解析稳定。

## 0.1.104 — 2026-11-24

- 移除 `local`、`record`、`testing` 中的存量 `as unknown` 强转，补齐 DRISL 映射校验与完整测试上下文类型。

## 0.1.103 — 2026-11-24

- 测试设备 `testing.ts` 允许同 key 重复 `register` 以支持测试中重开应用，并在 `online(true)` 时触发一次重折。

## 0.1.102 — 2026-11-24

- 测试设备 `testing.ts` 的 `projections.register` 同步支持 `dispose()` 与无变化摘要去重。

## 0.1.101 — 2026-11-24

- 测试设备 `testing.ts` 的 `projections.register` 改为微任务异步首次折叠并记录读取切片到 `device.queries`，与真实 `ProjectionService` 语义一致。

## 0.1.100 — 2026-11-24

- 测试设备 `testing.ts` 补齐 `ctx.projections.register`、`ctx.city.source` 与 `ctx.clock.day`。

## 0.1.99 — 2026-11-24

- 转出 `@pol/contract/projection`（`Unit`、`latest`、`entriesOf`、`EMPTY_PATHS`、`checkUnit`）与 `derive`，供工坊应用按统一投影路径编写模型。

## 0.1.98 — 2026-11-24

- 改从 `@pol/names` 引入 `NameService` 类型或从 `@pol/bundle-device/modules` 引入设备模块表；行为不变。

## 0.1.97 — 2026-11-24

- 健康协议的 `health-account` 与 `health-backend` 拆入新包 `@pol/health-kit`，去掉 `@noble/curves` 与 `@noble/hashes` 依赖；行为不变。

## 0.1.96 — 2026-11-24

- 删掉已取消的 `@pol/app-kit/pub`（zumind 0158 取消城的日志后无人使用）。

## 0.1.95 — 2026-11-24

- 健康的连接码（后端协议 3.5）前缀由 `SBHL1:` 改成 `ZUHL1:`（负责人 2026-11-24 定），`readLinkCode` 不再认旧前缀。连接码只在两台设备之间用、几分钟就作废，没有存下来的要迁移；两边要同时换，旧版本和新版本之间连不上。

## 0.1.94 — 2026-11-22

- 应用拿到的服务的类型（`context.ts`）搬进契约包，工具包照旧转出，应用不用改；工具包不再引用设备内核（它和内核原来互相引用，这个环没有了）。

## 0.1.93 — 2026-11-22

- 城的服务的类型（`CityServices`）改从契约包取说明，不再从主机的包取；`package.json` 不再列 `@pol/host`。

## 0.1.92 — 2026-11-22

- 源和模型、拒绝的句子搬进契约包 `@pol/contract`；`@pol/app-kit`、`@pol/app-kit/source` 照旧把它们交给应用（从契约包转出来），应用不用改。

## 0.1.91 — 2026-11-22

- 数据树的类型改从契约包 `@pol/contract/view` 取（原来在设备内核），行为不变。

## 0.1.90 — 2026-11-22

- `Ctx.clock` 可以有 `pause`（时钟的新方法；测试用的时钟可以没有）。

## 0.1.89 — 2026-11-21

- 删掉 `views/`（健康的旧约定 `views/health.ts` 和转出口 `views/health-backend.ts`）和 `./views/*` 导出：健康的模型类型在 `market/health/src/model.ts`，后端地址从 `@pol/app-kit/health-backend` 取。

## 0.1.88 — 2026-11-21

- 删掉 `envelope`（`src/envelope.ts`、`views/envelope.ts` 和 `./envelope` 导出）：健康和健康服务台按健康后端协议签 JWS 以后没有使用方了（前端质量标准第 26 条）。

## 0.1.87 — 2026-11-21

- 新 `@pol/app-kit/health-account`：健康账户（健康后端协议 0.1、0.2、3.5）。AMK 派生出账户号、Ed25519 签名钥匙、X25519 收件钥匙；JWS 签名、后端附签的验证（只认内建的公钥）、连接设备的码和核对码。纯函数，随机数和时间由调用方给，健康的视图和服务台的隔间共用。加了 `@noble/curves`、`@noble/hashes` 依赖（和 `@pol/zu` 同版本）。
- `health-backend`：所有网站都连开发后端 `https://api-dev-health.4seas.xyz`（正式后端还没换到账户协议），每个后端配一把附签公钥（`HEALTH_ATT_KEYS`）。
- `views/health`：健康的合约去掉 `detach`、`openResult`：按健康后端协议的新版本，签名和对结果的验证都在健康视图里做。

## 0.1.86 — 2026-11-21

- 一段录音 = 一条签名记录 + 几个文件（负责人 2026-11-21）：`kinds/tape.ts` 只剩 `tape/take`，段（`parts`）、标记（`marks`）、说话人（`speakers`）、翻页（`turns`）写在记录里，转写稿（`text`）和各语言译文（`translations`）是 JSON 文件，记录里写 CID 和 `blob`。删掉 `tape/part`、`tape/text`、`tape/mark` 和它们的类型（`Parts`、`Texts`、`TapeMarks`）。新增转写稿和译文文件的写法和读法（`transcriptBytes`、`readTranscript`、`translationBytes`、`readTranslation`，同样的内容写出同样的字节），和隔间里能用的 UTF-8（`utf8`、`fromUtf8`）。

## 0.1.85 — 2026-11-21

- 「园地」改名为「花园」（负责人 2026-11-21：「园地应用，改名为：花园」）：界面上的字、说明和注释都改了。

## 0.1.84 — 2026-11-21

- `ui.ts` 开头说部件的样子在哪的注释改指 `@pol/ui` 的 `src/tree/kit.css`。

## 0.1.83 — 2026-11-21

- `views/` 只剩健康的：`views/record.ts`（V0.2 视图形状的记录，活动的模型还在交给页面）搬到 `src/os-record.ts`，从 `@pol/app-kit` 根上导出；城里名字的规则 `SITE_NAME` 并进 `kinds/site.ts`（`views/garden.ts` 删）；健康后端的地址搬到 `src/health-backend.ts`（新出口 `./health-backend`），`views/health-backend.ts` 只为健康原样 import 转发；`views/envelope.ts` 照旧是信封的形状（健康要不带 Zu 代码地读它）。

## 0.1.82 — 2026-11-21

- 删掉旧契约 `views/identity`（`IdentityApi`、`RecoveryState`、`RecoveryCheck`）：设置里的「身份」一节和它的数据都在 `@pol/ui-identity` 里了。

## 0.1.81 — 2026-11-21

- 类型总表（zumind 0168）：`types.ts` 的 `declareTypes`、`typeTable` 和 pol 自己的 `POL_TYPES`；每个应用声明自己的类型。城的读法跟着记录走的规则改成新名字（`live/answer`）。

## 0.1.80 — 2026-11-21

- 删掉旧约定 `views/hack`（黑客松交给旧视图的 `api`）：负责人 2026-11-21 定黑客松不做了（zumind 0167）。`kinds/events.ts` 的注释不再列黑客松。
- 删掉旧约定 `views/aide`（助手交给旧视图的 `api`）：负责人 2026-11-21 定助手不做了（zumind 0167）。
- 删掉旧约定 `views/podcast`（播客交给旧视图的 `api`）：负责人 2026-11-21 定播客不做了（zumind 0167）。

## 0.1.79 — 2026-11-21

- 删掉旧约定 `views/hall.ts`（`HallApi` 等）：设置照 dsh 式重写后，模型和它的类型在 `packages/app-hall/src/model.ts`。

## 0.1.78 — 2026-11-21

- 删掉 `views/city-apps`：大使馆「本城的应用」改由工坊的模型（`@pol/app-workshop` 的 `model.ts`）和它的界面插件给。

## 0.1.77 — 2026-11-21

- 删掉旧约定 `views/log`（`LogApi` 和它的类型）：日志的模型和类型在 `packages/app-log/src/model.ts`（P3）。

## 0.1.76 — 2026-11-20

- 删掉旧约定 `views/tape`（`TapeApi`、`TR_LANGS`）：录制的模型和类型在 `market/tape/src/model.ts`（P4）。

## 0.1.75 — 2026-11-20

- 删掉 `views/live.ts`：现场照 dsh 式重写后，模型和它的类型在应用自己的 `market/live/src/model.ts`。

## 0.1.74 — 2026-11-21

- 删掉旧约定 `views/friends`（友人交给旧视图的 `api`、相遇码）：负责人 2026-11-21 定友人不做了（zumind 0167）。`local.ts` 的注释不再拿睡眠和友人的备注名举例。

## 0.1.73 — 2026-11-21

- 删掉 `views/plaza.ts`：广场照 dsh 式重写后，模型和它的类型在应用自己的 `market/plaza/src/model.ts`。

## 0.1.72 — 2026-11-21

- 旧约定 `views/garden` 只留 `SITE_NAME`（身份的页和 `kinds/site.ts` 还从这里取）：园地的模型和类型在 `market/garden/src/model.ts`（P4）。

## 0.1.71 — 2026-11-21

- 测试用的设备（`testing.ts`）在没人登录时（`me: ""`、`as("")`）照内核那样拒绝写入和删除：`word` 是 `auth`，句子是「这台设备上还没有打开身份。」，先记一次「问过身份」（`askedForIdentity`）。应用的测试因此能看出自己有没有先挡「没有身份」（质量标准第 12 条）。

## 0.1.70 — 2026-11-21

- 删掉旧约定 `views/curate` 和只为它留着的 `views/events`（`PictureRef`）：策展的模型和类型在 `market/curate/src/model.ts`（P4）。

## 0.1.69 — 2026-11-21

- 删掉 `views/embassy.ts`：大使馆照 dsh 式重写后，模型和它的类型在应用自己的 `market/embassy/src/model.ts`。

## 0.1.68 — 2026-11-21

- 删掉旧约定 `views/sola`：Social Layer 的模型和类型在 `market/sola/src/model.ts`（P4）。

## 0.1.67 — 2026-11-21

- 删掉旧约定 `views/sleep`：睡眠的模型和类型在 `market/sleep/src/model.ts`（P4）。

## 0.1.66 — 2026-11-21

- 删掉旧约定 `views/passport`：护照的模型和类型在 `packages/app-passport/src/model.ts`（P3）。

## 0.1.65 — 2026-11-21

- 删掉旧约定 `views/echo`：回声的模型和它的类型在 `market/echo/src/model.ts`（P4）。

## 0.1.64 — 2026-11-21

- 删掉旧约定 `views/health-desk`：健康服务台的模型和类型在 `market/health-desk/src/model.ts`（P4）。`views/health-backend`、`views/envelope` 留着，健康也用。

## 0.1.63 — 2026-11-21

- 旧约定 `views/events` 只留 `PictureRef` 一个类型（策展的旧约定 `views/curate` 还用它，策展重写时删）：活动的模型和它留出的位置的类型在 `market/events/src/model.ts`（P4）。

## 0.1.62 — 2026-11-21

- `ctx["svc.art"]` 带上主机 `art` 服务（照一句话画图）说明的类型（`CityServices`、`AppServices` 各一行）；还没有应用用它，活动的纪念章（`market/events` 的 `medals`）要接它。

## 0.1.61 — 2026-11-21

- 城的读法里，现场的赞、隐藏、投票，自己签到，以及翻页、投票所指的记录，作者重签以后跟着到新记录（zumind 0166）。

## 0.1.60 — 2026-11-21

- 删掉旧约定 `views/local`：在地传输的模型类型在 `market/local/src/model.ts`（P4）。

## 0.1.59 — 2026-11-20

- 删掉旧约定 `views/archive`：档案馆的模型类型在 `market/archive/src/model.ts`（P4）。

## 0.1.58 — 2026-11-20

- `ctx["svc.shot"]` 带上主机 `shot` 服务（链接截图）说明的类型（`CityServices`、`AppServices` 各一行）；还没有应用用它。

## 0.1.57 — 2026-11-20

- 删掉旧约定 `views/services`：「服务」的模型类型在 `packages/app-services/src/model.ts`（P3）。

## 0.1.56 — 2026-11-20

- 城替 V0.2 作者保留的内容（读法）改成本来的类型（zumind 0165）：不再是 `v02-<类>/<种>`，就是 `ev/event` 这些，正文是作者那条，`v02` 字段写原作者（`by`）、原键（`key`）、来源（`from`）、活动是否上过日历（`listed`）。`isReading` 认出读法；`Kind.list` 查写给城的记录时把读法筛掉，`readV02().with()` 再把它放回作者的位置，应用的调用不变。作者重签以后，别人写给读法的记录（如报名）跟着到作者的新记录。公开活动的方法升到第 4 版，类只剩 `ev`、`sola`、`v02`。

## 0.1.55 — 2026-11-20

- `views/health-backend`：健康后端按页面所在的网站选：`zuchiangmai.com`、`www.zuchiangmai.com` 连 `https://api-health.4seas.xyz`，别的网站（预览站、本机）连 `https://api-dev-health.4seas.xyz`（`healthBackendFor`）。原来的 `api-dev-mirobody.4seas.xyz` 已停用。

## 0.1.54 — 2026-11-20

- `Source`、`cell`、`Model`、`Tile`、`isSource`、`isModel`（`src/source.ts`，也从 `@pol/app-kit/source` 单独出）：模型交给界面的源，两次变化之间是同一个引用；隔间里能用。`ctx.city` 多了 `settled`（只读本机）。测试设备多了 `model(名字)`、`settle()`，能驱动模型。删掉 `views/bulletin`、`views/clock` 两份旧约定（P0b，zumind 0160）。

## 0.1.53 — 2026-11-20

- 应用拿到的 `ctx["svc.ai"]`、`svc.stt`、`svc.link`、`svc.geo`、`svc.feed`、`svc.sola` 带上了各自说明的类型：调用名、字段写错，类型检查就不过；回答有类型。别的服务照旧是不带类型的 `ServiceBridge`。新增 `CityServices`、`CallInput<服务, 调用>`、`CallOutput<服务, 调用>`，和 `KeyedService`（ai、stt 都有的 `state`、`key` 两个调用）。只 `import type` 主机的说明，打包里没有主机的代码。

## 0.1.52 — 2026-11-20

- `PAGE_SERVICES` 和 `AppContext` 里的插槽服务改名 `views`（`ctx.views.show`、`register`、`refresh`），`definePage` 和测试设备跟着改。

## 0.1.51 — 2026-11-20

- 新增 `@pol/app-kit/envelope`：应用以本人身份签一份不写进城里的声明（签名信封）给城外的服务，记录头不带 body、key 是内容的 SHA-256，所以交给内核的记录里没有 CID（应用的打包里有自己的一份 Zu 代码，内核不认它的 CID）；以及打开、验一份信封。`views/health`、`views/health-desk` 的约定跟着改：健康的 `detach` 签信封、`openResult` 验结果；服务台只剩签名、备注和最近扫码。
- `views/health` 不再有 `former()`（V0.2 的身份号）：健康不读 V0.2 留下的数据。新增 `views/health-backend`：健康和服务台共用的健康后端地址。

## 0.1.50 — 2026-11-20

- 城从 V0.2 带过来的读法按它代表的记录种类分开类型（zumind 0159）：读法的类型是那条记录的类型在类前面加 `v02-`（`ev/event` 的读法是 `v02-ev/event`），`asTypeOf`、`standsFor` 两头换；`AS_TYPE`（`v02/as`）没有了，正文里的 `type` 和记录头对不上的不读。`readV02(store, city, read, follow?)` 要调用的人写明读哪几种（`ev/*` 是一整类），只向主机取这几种和要跟的那几种的读法，问没取过的种类会报错；日历取 `v02-ev/*`，档案取 `v02-arc/item` 和它跟的 `v02-ev/event`，一个人的网站（`readSite`）取 `v02-site/card` 和 `v02-site/page`。活动的方法（`pub/events.ts`）的 `classes` 加上 `v02-ev`，版本 3。测试设备多了 `queries` 和 `typesAsked`：应用向记录库问过哪些类型。

## 0.1.49 — 2026-11-20

- `views/passport`：`pages()` 的次序里写明，这个网页所在的城排在住着的城最前。

## 0.1.48 — 2026-11-20

- `GardenReader.open` 多了可选的 `upload`：上传网页在主机上的地址和名片上的名字。

## 0.1.47 — 2026-11-20

- `readSite`：替身，或者城说接续了某个 V0.2 身份的 DID，自己还没签时显示城留着的名片和页面。

## 0.1.46 — 2026-11-20

- `HallApi` 多了 `cities`、`quiet`、`forgetCity`、`leave` 和 `HallCity`。

## 0.1.45 — 2026-11-20

- 新的视图约定 `views/passport`：护照交给视图的一份 `api`（持有人、每座城一页、丝带的位置、出示的码、入城、申请、扫到的码）。

## 0.1.44 — 2026-11-20

- `views/identity` 的 `confirm`：说明改成只核对完整的恢复密钥，不再认它的最后几位。

## 0.1.43 — 2026-11-20

- 大使馆城志条目可带 `fields`；设置的签名记录带 `appName`；签名记录接口加 `signer`。

## 0.1.42 — 2026-11-20

- 新的 `refusal`、`notYet`、`malformed`：应用的拒绝和开发者错误给看的人一句可翻译的话；现场接口加 `settled()`。

## 0.1.41 — 2026-11-20

- 园地接口加 `takeName`、`templateWords`；播客状态加 `feeds`。

## 0.1.40 — 2026-11-20

- 现场接口加 `canSay()`；布告栏的活动带 `tz`；Social Layer 页面的接口 `SolaBoard`。

## 0.1.39 — 2026-11-20

- 策展、设置的视图接口加 `settled()`：读完前界面不下结论。

## 0.1.38 — 2026-11-20

- 大使馆的约定：`setOpen({ on })` 签城的名片上的公开与否，城的 `open` 从名片读，城志多一种 `polis/open`（zumind 0153）。

## 0.1.37 — 2026-11-20

- `@pol/app-kit/pub` 的活动方法读城从 V0.2 留下的东西（`v02/as`、`v02/link`），和 `readV02` 用同一份读法：`kinds/v02.ts` 拆出纯函数 `v02ArchiveOf`（`readV02` 查询以后调它，行为不变），另外导出 `readEntry`、`V02Entry`、`V02Held`、`RealRecord`。读出来的有：旧版活动（`archived`、`listed`），旧版的报名、主办名单、通过与否、签到；替身按城的 `v02/link` 算作接续它的人；作者重签的活动接替旧版的一场，V0.2 上过日历的不必再审（`listedBefore`）；城自己收进来的同一场活动接替旧版的和作者重签的那一场，键是旧引用的报名、通过与否、签到、审核跟过去（`hereOf`、事实里的 `was`）。旧版的通过与否、签到按 V0.2 的时刻和旧版的主办名单判；作者重签的记录沿用旧版条目的时刻；旧版的审核不定结果，V0.2 的结论就是 `listed`；旧版的签到照算（`calendar()` 不读它们）。方法版本升到 2。

## 0.1.36 — 2026-11-20

- Social Layer 自动收入的授权（`sola/auto`）按签的那一刻判（zumind 0152）：签的时候签名人是策展人或协调者才算数，之后卸任照样算，直到签的时候能审的人签一条更新的；签的时候不能审的，以后被任命也不算。`takenInNow` 照这条判，授权人卸任以后收进来的活动仍在日历上。新的 `reviewerAt`（某人在某一刻能不能审，读视图的 `terms`）和 `newestByReviewers`（每个键里签的时候能审的人签的最新一条）。测试设备加 `terms()`。

## 0.1.35 — 2026-11-20

- 新的视图接口 `@pol/app-kit/views/city-apps`：大使馆「本城的应用」的应用列表、默认安装、下架。

## 0.1.34 — 2026-11-20

- 大使馆接口加 `setAdmit`，城加 `admit`（名片上的入城方式）。

## 0.1.33 — 2026-11-20

- 广场的素材带上链接的网址（`url`）。

## 0.1.32 — 2026-11-20

- 大使馆接口加 `keys()`，`setKey`、`probeKey` 改为真正调用主机；城志条目可带 `what`（哪把密钥）。

## 0.1.31 — 2026-11-19

- 新的 `@pol/app-kit/pub`：把城的公共日志整理成事实的共用方法（zumind 0149）。`Method`（`init`、`step`、`clone`，带名字、版本和读的类）、`LogRecord`、`CityAt`（记录在城的顺序里那一刻的职权）、`effectiveAt`（城收到的时间知道时，`at` 早于它 3 天以上或晚于它 60 秒以上就用收到的时间）；第一个方法 `eventsMethod`，读 `eventFacts`、`allEvents`、`happenings`。职权按每条记录在城的顺序里那一刻判，撤下的活动报名和签到照留，同一时刻先比时间再比 CID（按 CID 的字节）。还没有应用用它。

## 0.1.30 — 2026-11-19

- 大使馆接口的 `edit`、`logo` 改为真正提交（协调者的 `pol/card`），不再一律报错。

## 0.1.29 — 2026-11-19

- 记录上的「未送出 / 送出中」改为「未发送 / 正在发送」；测试用的离线报错改为「无法连接到本城。这一步需要联网。」

## 0.1.28 — 2026-11-19

- `LogRecord.stands`：`v02/as` 那一条代表的记录类型。

## 0.1.27 — 2026-11-19

- 新契约 `views/identity`（`IdentityApi`、`RecoveryState`、`RecoveryCheck`）和 `views/services`（`ServicesApi`、`SourceCard`、`SourceKey`）。
- `views/hall`：`HallApi` 多了 `city`、`space`、`signed`、`apps`，和类型 `HallSpace`、`HallSigned`。

## 0.1.26 — 2026-11-19

- `AppServices.near`：设备的同网（只有 `open`），应用写在 `inject` 的 `optional` 里；`Grants.near.topics` 是它能打开的话题。
- 测试设备 `start(app, { near })`：给一个假的同网；没给就没有。打开授权里没有的话题，在到假的之前就拒绝，和内核一样。
- `views/local`：`open` 的说明改成经设备的同网打开，设备没有同网时才抛错。

## 0.1.25 — 2026-11-19

- V0.2 从别的平台收进来的一场，城自己再收进来以后（城签的 `ev/event`，来源相同），城的这一条就是这一场：`readV02` 的 `with` 不再给出城留着的那一条，`here` 把指着它的引用（报名、档案、录音）带到城的这一条上。以前这条规则写在活动应用和 `calendar` 里，只管藏，不管跟着走：真实数据里 330 场是这样收进来的，上面挂着 1 条报名、3 条档案、5 段录音。
- 在 V0.2 里手工收进这一场、升级后又签了一遍的人，他那一条也让给城的这一条，不会一场出现两次。
- 新增 `V02Archive.was(ref)`：一条记录接替了谁（城留着时的引用、V0.2 的记录号、让位的那一条的引用），旧地址靠它找到现在的这一场。
- 变了的行为：授权关掉以后，城收进来的那一条等审核，和城的任何记录一样；V0.2 留下的那一条不再重新露出来。

## 0.1.24 — 2026-11-19

- `sameSource`：平台和活动编号相同、两边又没有写出不同的组，就是同一场。V0.2 早先手工收的活动来源里没有组编号（真数据里 12 场），原来对不上，城自己再收一遍以后日历上同一场出现两次。

## 0.1.23 — 2026-11-19

- 录制的记录种类（`tape/take`、`tape/part`、`tape/text`、`tape/mark`）挪进共用的 `kinds/tape.ts`（`Takes`、`Parts`、`Texts`、`TapeMarks`），录制和档案馆都读；形状不变。
- 旧版的读法（`readV02`）也跟着 `tape/take` 的引用走：正文里的 `take` 和 `event`、`item` 一样换到作者重签的那一条。
- 视图约定 `ArcTape` 补齐 V0.2 播放器读的：每段文件、标记、带时长和说话人的句子、字幕译文、`archived`。

## 0.1.22 — 2026-11-19

- 视图约定 `Ev` 多了 `was`：这一场在 V0.2 里的活动号（城留着的、主办重签的都有）。

## 0.1.21 — 2026-11-19

- `kinds/events.ts`：城自己签的活动，是从 Social Layer 的一个组收进来的、这个组的自动收入授权现在有效（在任的人签的最新一条 `sola/auto` 开着、交给本城），不用审就进日历（`takenInNow`，照 V0.2 自动收入的钥匙签的直接进）；没有这样的授权就和别人建的一样等审。`calendar` 多收一项 `grants`，`readCalendar` 自己读 `sola/auto`（`IntakeGrants`）。
- `kinds/source.ts`：`sameSource(a, b)`，两个活动的 `src` 是不是同一个平台、同一个组的同一场（`from`、`id`、`gid` 都是非空字符串、完全相等）。读 V0.2 封存的活动的地方用它：城已经自己收进这一场时，封存的那一条不再画。
- `views/sola.ts`：`autoOn` 和 `SolaAutoStatus.key` 的说明照现在的做法改（交给城的主机）。
- 旧版留下的活动若是从别处收进来的，城自己又把同一场收了进来（`sameSource`），日历上只留城自己的那一条。
- `kinds/v02.ts`：谁接续了哪个旧身份，只认城签的 `v02/link`，不再照形状认本人签的 `v02/from`（应用验不了里面旧钥匙的声明，别人可以抢先冒领）。

## 0.1.20 — 2026-11-19

- 新的 `kinds/v02.ts`：读城替还没升级的作者签的 `v02/as`（只认城自己签的），按各类型自己的 schema 读成 `Item<T>`，`by` 是 `did:v02:<旧身份号>`，标 `archived`（活动另有 `listed`）；读不通的丢掉并计数（`dropped`）。作者用 `v02/from` 连上的 DID 重签了同一类型、`v02.id` 相同的记录（名片是同一个键上本人的任何一张），这一条就让位；指向它的引用经 `here` 跟到重签的那一条，替身经 `links` 认成现在的 DID。
- `readCalendar` 带上旧版的活动：V0.2 上了日历的（`listed`）照旧在日历上、只读，不审、不改、不删；报名照 V0.2 算；重签后的那一场 V0.2 列过的不必再审。`calendar()` 多了 `links`、`listedBefore`，`Happening` 多了 `archived`。
- `readArchive` 带上旧版的素材（只读，谁也藏不掉），素材的活动跟到那一场现在的记录；`readSite` 本人还没写名片时用旧版的那张。
- `RecordType` 多了 `fits(body)`；`Item` 多了 `archived`、`listed`；视图约定 `Ev`、`CurateEvent`、`ArcBlock`、`ArcComment`、`BoardNotice` 多了 `archived`。

## 0.1.19 — 2026-11-19

- `views/health.ts`：`former()` 改成异步（`Promise<string | undefined>`），应用在问的时候读本人的 `v02/from`，视图不会赶在读完之前拿到空的。

## 0.1.18 — 2026-11-19

- `AppServices` 多了 `keys: Pick<KeyService, "sign">`：只签不写的记录头（门票）；测试设备的 `keys.sign` 用每人一把的测试密钥真签，只签授权里的类型、只以本人签。
- `views/events.ts`：`ticket`、`readTicket`、`CheckHow.ticket` 的说明照现在的做法改（门票不再等内核）。

## 0.1.17 — 2026-11-19

- `kinds/events.ts`（只加，不改已有的）：`FileRef`（Zu 的 blob 引用，按形状认）和 `fileCid`；活动多了 `coverFile`（封面图本身，`ctx.files.put` 给的 `ref` 原样写进去，主机才跟着收文件）；从 Social Layer 收进来的活动带的 `src`、`srcHosts`、`image`、`stateFrom` 也写进 schema。
- 新的共用记录 `ev/trash`（`Trash`，原是策展自己的）和 `binnedOf`：在任的策展人、协调者最新一条说删了，这一场在每个应用里都不见；`calendar()`、`readCalendar` 照办，`keepBinned` 留着它（标 `binned`）给策展恢复用。
- `views/curate.ts`：`CurateEvent` 多了 `coverType`、`image`，`src` 是真的来源，`coverOf` 给 `PictureRef`。`views/sola.ts`：`SolaScope`，`pull`，`retry`、`autoOn` 和状态的说明照城的服务改。
- `views/events.ts`：`coverOf` 给 `PictureRef`（文件的 CID 和类型，或别处的图片地址），`Ev.coverType`，`waiting()`、`serves()`；`covers`、`uploadCover`、`linkCard`、`places`、`importFrom` 的说明照现在的做法改。

## 0.1.16 — 2026-11-19

- `kinds/archive.ts` 只加不改：`blobSchema`（一个 blob 引用的样子）；`arc/item` 的 `pic`、`arc/file` 的 `file` 和 `cover` 多一个可选的 `blob`，放 `ctx.files.put` 给的引用，本城的主机凭它收下文件。
- `views/archive.ts`：`ArcBlock.src`（一个地址）换成 `pic`（图的 CID）和 `picType`，视图经 `os.file` 显示；`pending` 也算上还没送到的文件；新的 `canCard()`。
- `views/podcast.ts`：`keepFile` 给回带 `cid` 的 `PodcastFile`；`PodcastState.cover` 是封面的 CID，多了 `coverType`；`feed` 来自城的 `feed` 服务。
- `views/garden.ts`：`GardenReader` 去掉 `media`（访客页按 CID 经 `os.file` 显示，类型在 `Published.files` 里）；`canLook`、`looking`、`fillCard` 经城的 `link` 服务；`fileUrl` 和 `media` 一样。

## 0.1.15 — 2026-11-19

- `@pol/app-kit/ticket`：门票。`mintTicket(sign, who, city, event, at)` 用本人的钥匙当场签一条 `ev/ticket` 的头（键是这一场的 ref，发往这座城，内容是空的），不存、不发，只放进二维码（`os:ticket:…`）。主办读：`readTicketCode` 看样子，`checkTicket` 看城、这一场、这个人、时间（签后 60 秒内，快不过 5 秒），`verifyTicket` 再用 `ctx.store.verify` 验签名。签门票不弹确认框（zumind 0142）：应用注入 `keys`，授权里列上 `ev/ticket`。

## 0.1.14 — 2026-11-19

- `views/log.ts`（日志，`LogApi`）和 `views/hall.ts`（设置的语言与数据，`HallApi`）：随 pol 来的两个插件交给视图的那一份的类型。

## 0.1.13 — 2026-11-19

- `AppServices` 有了 `svc.<名>`（`ServiceBridge`，只有 `call`）；`AppContext` 的第二个参数是可有可无的服务（`undefined` 表示设备现在没有）；`Inject`、`ServiceFailure` 两个类型。
- 测试设备：`start(app, { services: { ai: async (call, input) => … } })` 给假的城的服务，`calls` 记下每一次调用，`serve(name, fake)` 给或拿走一项服务，`failure(word)` 演主机说不。没给的服务：必需的调用时抛 `none`，可有可无的是 `undefined`；断网时抛 `offline`。

## 0.1.12 — 2026-11-19

- `readArchive` 也照档案馆的 `arc/mark` 过滤：作者收起、隐藏、不公开的，和在任协调者隐藏、收起的，城里别的页面（广场、回声）不再读到；`private` 的素材也不读。
- `views/health.ts`、`views/health-desk.ts`、`views/garden.ts`、`views/archive.ts` 等各应用的约定。

## 0.1.11 — 2026-11-19

- 数据页：一次读取结束时应用已经卸了，不再去重画（原来会留下一个没人接的错误）。
- 测试：每个工坊应用都经真的加载器、隔间和它清单里要的授权跑一遍（`test/installed.test.ts`）；测试设备记下应用交出的每一个视图（`allShown()`）。

## 0.1.10 — 2026-11-19

- `views/archive.ts`：档案馆交给视图的那一份（`ArchiveApi`）的类型：V0.2 的世界（频道、素材、连接、评论）和动作。
- `kinds/archive.ts` 只加不改：`arc/item` 多几个可选字段（`about`、`desc`、`site`、`pic`、`private`、`sharer`、`from`）；新导出 `FileMaterials`（`arc/file`：图片和文件，字节按内容号由文件服务存）和 `Marks`（`arc/mark`）。

## 0.1.9 — 2026-11-19

- `kinds/events.ts`（只加不改）：`EventBody` 多了 V0.2 的可选字段（时区、谁看得到、状态、议程、封面、底色、花纹、记录员、主持、直接加的人、计划人数、审批、标签、纪念章）；新的记录 `Edits`（`ev/edit`）、`HostLists`（`ev/hosts`）、`Decisions`（`ev/ok`）；`ev/seen` 多了 `event`、`how`、`undo`。`hostsOf`、`hostAt`、`bodyOf`、`checkedIn`、`reviewersOf` 给各应用同一套判法；`readCalendar` 也读联合主办的改动和签到，`Happening` 多了 `hosts`，撤销了的签到、删掉了的活动不再算。
- `views/events.ts`：活动交给视图的那一份（`EventsApi`、`Ev`）的类型。

## 0.1.8 — 2026-11-19

- 应用能用 `ctx.data.remove`；测试设备也有。
- `views/record.ts` 不再从内核引入类型，视图那一侧读得了。

## 0.1.7 — 2026-11-19

- `AppServices` 加上 `files`（`put`、`read`、`state`、`watch`）；`Grants` 加上 `files.write`（应用能存的媒体类型）。
- 测试设备有在内存里的 `ctx.files`：离线时存的文件是 `pending`，`online(true)` 以后是 `sent`；`device.files` 列出存了什么。

## 0.1.6 — 2026-11-19

- 视图的约定按子路径引入：`@pol/app-kit/views/<应用>`，不再从包的入口整批导出，各应用的约定互不相干。
- `views/record.ts`：`osRecord(type, item, links)` 把一条记录摆成 V0.2 的视图读的形状（`OsRecord`）。

## 0.1.5 — 2026-11-19

- `views/bulletin.ts`：布告栏交给视图的那一份（`BulletinBoard`）的类型。视图是随 pol 来的 V0.2 的那一块板（`packages/ui`），应用和视图只靠这一份约定。
- 应用能看到 `ctx.slots.show`；测试设备记下应用交出了什么（`device.shown()`）。

## 0.1.4 — 2026-11-19

- 修：`definePage` 在记录变了以后重读页面时用了 `setTimeout`，应用的隔间里没有它，所以装着的应用不会自己重读（控制台有一条 `setTimeout is not a function`）。改成不用定时器：一次重读进行中又来了变化，读完再读一次。
- `npm run check:market` 现在会在隔间里通知每个应用的页面「记录变了」，这类毛病当场卡住；也检查清单的 `icon` 是页面有的图标或图。

## 0.1.3 — 2026-11-19

- `Item` 带 `pending`；`ui.unsent(item)` 在一条还没送到本城的记录旁边写「未送出」（离线）或「送出中」（在线）。
- `ui.button(..., { net: true })`：要等本城回答的那一步，离线时按钮写「… · 要联网」，按不动。
- 测试设备多了断网：`start(app, { offline: true })` 和 `device.online(up)`。断网时写的记录带 `pending`，`confirmed` 的写入失败；连上时通知页面重读。

## 0.1.2 — 2026-11-18

- 应用的页面在本机记录变化时自己重读（不显示「忙」），别人写的新记录不用刷新就出现。
- `AppServices.store` 加上 `watch`；记录种类的 `put` 新增 `confirmed`，给只有主机收下才算数的记录用。
- 页面上显示的失败是内核给的中文句子，不再是英文原文加查询地址。

## 0.1.1 — 2026-11-18

- 新增共用的记录种类 `kinds/site.ts`（名片、页面、名字），服务类型里加 `garden`，测试设备里加假的 garden。

## 0.1.0

- 新建：工坊应用的写法。服务的类型（`AppContext`）、每种记录一份 schema（`record`、`s`）、页面的状态与路径（`definePage`）、共用的界面部件（`ui`）、测试用的假设备（`@pol/app-kit/testing`）。
