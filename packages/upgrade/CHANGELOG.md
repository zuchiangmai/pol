# @pol/upgrade

这个包自己管版本，和别的包无关。

## 0.1.15 — 2026-11-20

- 说明里补上：门口的公开（`polis/open` 的 `on`）pol 有地方放了（城的名片 `listed`），升级还不搬，V0.2 默认不公开、pol 默认公开，升级来的城怎么办待负责人定（zumind 0153）。

## 0.1.14 — 2026-11-20

- 测试：用 V0.2 自己的代码做出来的测试城（`fixtures/v02-city`），把城的读法同时交给 `readCalendar` 和 pub 的活动方法对照：没人升级时、有人升级重签以后，日历上的活动、内容、主办、审核状态都一样；只有两处有意不同：活动开始以后才签的报名不算，V0.2 的签到算。

## 0.1.13 — 2026-11-20

- 说明改成授权、订阅按签的那一刻判（zumind 0152）：设备重签的那一刻签名人还没拿回角色的，这两条不算，要他拿回角色以后在策展里重新打开。行为没有变。

## 0.1.12 — 2026-11-20

- 升级签城的名片时一起写上入城方式（`admit`），大使馆的入城方式选项升级后立即可用，不必等主机重启。用真实公开数据从头跑过一次：名片带上了 V0.2 的城名、简介和标志，活动 350 场、旧版内容 1693 条照旧，0 条失败。

## 0.1.11 — 2026-11-19

- 升级时把 V0.2 城的简介和标志一起写进城的名片（以前只带名字）；只有放不进名片的标志才列在「没带过来」里。

## 0.1.10 — 2026-11-19

- 找旧身份的继承人、看默认安装时，只开写过这两种记录的人的文件（经 `@pol/host` 的全城目录），不再逐个打开全城每个人的文件。

## 0.1.9 — 2026-11-19

- 升级时带过来的应用多了 V0.2 的「有记录就有应用」：从别的应用拆出来的布告栏、友人、园地、黑客松、Social Layer、录制，本人有那几类记录、又没有自己装过卸过，就算装着（V0.2 `apps-core.js` 的 `adopt`）。以前这些人升级后桌面上少了这几个应用。

## 0.1.8 — 2026-11-19

- 文档：「城对封存的读法」写明，V0.2 从别的平台收进来的活动在城自己再收进来以后让位给城签的那一条。
- 录音搬过来：每一段 V0.2 会显示的录音（属于本城、搬过来的活动；它的录音素材没有隐藏、不公开、删掉），照 V0.2 的 `lib/tape.js` 读成录制的记录，由录的人重签，也由城签成 `v02/as`，第二天就看得到：`tape/take`（标题是 V0.2 录制列表上写的那一场的标题）、每段文件 `tape/part`（文件写 CID，`KEEP/files` 里有字节时带 `blob`）、转写 `tape/text`（录的人的，加上主办、记录员、名册上的协调者补的；改字照用，改空的那句不显示；一条 V0.2 转写一条）、标记 `tape/mark`，录音素材是一条 `tape-<录音键>` 的笔记。那一场的主办没升级时 `event` 写替身的引用。V0.3 放不下的剪掉、记在 `v02.cut`：实时字幕的钥匙、说话人名字、逐句译文、图文稿翻页。
- 档案馆的图片、文件（`arc/block` 的 `image`、`file`）搬成 `arc/file`，规矩和链接、笔记一样（说明、分享者、活动）；字节按 CID，`KEEP/files` 有的带 `blob`。整张写在记录里的图，主机在城的读法签完以后把字节存进 blobs（报告的 `files` 算在里面）。问答、图文稿 V0.3 没有种类，照旧只封存。
- 设备的授权 `WRITES` 加上这几种（`tape/take`、`tape/part`、`tape/text`、`tape/mark`、`arc/file`），并有测试看着：转换出什么类型，设备就得能签什么类型，设备的组合包也得给。
- 城的读法按「第一次来的人最先要看的最后签」的次序签：设备取一批记录是从新到旧取的，活动和名片先到，录音的分段和转写（占大多数）后到。真数据上一台新设备取完 1,693 条要三十多秒，原来活动排在最后。
- 转换的上下文多了 `kept`（V0.2 存着的文件的大小）和 `coordinators`（名册上的协调者）；设备一面从城签的名册读协调者。

## 0.1.7 — 2026-11-19

- V0.2 的 Social Layer 设置跟着签的人过来（`src/convert-sola.ts`）：本人升级时，自己签过、V0.2 还算数的那一条重签成 `market/sola` 的记录：自动收入的授权 `polis/sola` → `sola/auto`（`key` 换成 V0.3 城的 DID，起始日期、每周重复、标签、组名照旧；V0.2 服务器的地址 `host` 不带，写进 `v02.cut`）、`sola/follow`、`sola/rule`（两张对照表合成一张场地表）、`sola/bind`（`via` 不带）、`sola/pick`（键是活动在 V0.3 的引用，等活动的作者升级）、`sola/skip`（一个编号一条）、`polis/account` → `sola/account`（等对上的居民升级）。哪一条算数照 V0.2 自己的规矩：名册快照新增的 `sola`（`export-roster.mjs` 用 V0.2 的 `bindOf`、`ruleOf`、`followsOf`、`grants`、`picksOf`、`skipsOf` 和签的那一刻的任免算），没有时取每个键最新的一条。城的读法（`v02/as`）不带这些：设置只认在任的人签的，封存的授权不能打开自动收入。
- 设置是这个路径上最新的一句话：设备上重签时，这个路径上已经有本人签过的、或者任何人在 V0.3 里签的（正文里没有 `v02`），V0.2 的那条就不签，重跑多少次都一样。
- 导入多一遍（5c）：V0.2 的审核人删掉的（名册的 `trashed`）、跳过的（算数的 `sola/skip`）Social Layer 活动，城各签一条 `sola/skip`（键是那边的编号），自动收入不再收回来；删除时勾了「同系列之后的一并删除」的，带上 `series`。重跑不签；报告里有 `skips`。`/.well-known/pol-upgrade/items` 多给 `sola`。
- 设备的授权 `WRITES` 补上转换一直在出的 `ev/hosts`、`ev/ok`，加上 Social Layer 的七种。
- `scripts/fetch-public.mjs`：照来访的页面那样读一座 V0.2 城的公开记录（只 GET，请求之间停一下，断线重问，只打条数），摆成 V0.2 落盘目录的样子，给上线前用公开记录空跑一遍。

## 0.1.6 — 2026-11-19

- 设备一侧读出这个人在 V0.2 里自己装、自己卸的应用（`old-apps.ts` 的 `oldApps`，照 V0.2 的 `apps-core.js` 读他自己的 `os/install`、`os/uninstall`，改过名的 id 算到新 id 上）。

## 0.1.5 — 2026-11-19

- 城替每一条验得过的 `v02/from` 签一条 `v02/link`（`{ id, did }`，键是旧身份号）：应用在沙盒里验不了旧钥匙的声明，照形状认会被人抢先冒领（借走旧名片的名字、藏掉别人的存档条目），所以应用只认城签的这一条。

## 0.1.4 — 2026-11-19

- 升级完的第二天城看起来和 V0.2 一样：封存以后，城把整份封存当每个 V0.2 身份都升级了那样转一遍，每一条签一条 `v02/as`（城对封存的读法：作者会签的类型、键、正文，人一律写替身 `did:v02:<V0.2 身份号>`，活动带 `listed`）。应用只读着显示，作者自己签了就让位。以前作者没升级以前城里什么都看不到，Social Layer 自动收入的那几百场活动永远看不到。重跑不签，正文变了在同一个键上换；报告里有 `as`。
- 名册快照多了 `listed`（V0.2 自己的 `events()`、`inCity()` 算的日历上的活动）和 `defaults`（V0.2 自带的应用和城设的默认安装）。没有 `listed` 的旧快照，活动一律不上日历，日志和报告写明。
- V0.2 的默认应用（活动、档案馆、广场、现场、策展、大使馆，加上城设的、pol 带着的）由城签 `app/default`；那个路径上已经有人签过的不签。什么都没装的人经工坊的 `applyDefaults` 装上。报告里有 `defaults`、`defaultsSkipped`、`defaultsNone`。
- 从别的平台收进来的活动带上 `src`、`srcHosts`、`image` 和 `stateFrom`（V0.3 的 `kinds/events.ts` 有位置了），不再记进 `v02.cut`；替居民录的 `host` 照旧不带。
- `ev/hosts`（主办名单）、`ev/ok`（报名通过、不通过）转成 V0.3 的同名种类，作者重签。
- 报告的 `cityNotCarried` 写出 V0.2 的城说过、V0.3 没处放的（介绍、标志、自己的服务器、门口）。README「只封存」补上邀请和图片、录音、文件。

## 0.1.3 — 2026-11-19

- 城里能审的人在 V0.2 删掉的活动（`polis/trash`）不再在 V0.3 里冒出来：V0.2 哪里都不显示它们，以前转换只看作者自己的 `removed`，作者升级以后会重签。名册快照多了 `trashed`（`scripts/export-roster.mjs` 用 V0.2 自己的 `ev.js` `events()` 算），主机的 `/.well-known/pol-upgrade/items` 一起交出；快照里没有时，最新一条 `polis/trash` 说删了的就不搬，不管谁签的。指着这些活动的报名、审核也不搬。设备的 `itemsFromHost` 换成 `verdictsFromHost`。
- 封存时主机一时拿不到城的钥匙（「busy」，比如和目录的连接被断开）的那几条，同一遍里隔一会儿再试几次（`whileBusy`）；还不行的在日志里写明是哪一条。以前只记一个数，要等下次启动。

## 0.1.2 — 2026-11-19

- 迁到 did:webvh 的人（V0.2 钥匙环第 2 版）能接上了：主机和设备照 V0.2 自己的规矩认签名钥匙 Kⱼ——从 V0.2 留下的 `id/did` 记录和 `KEEP/did/<SCID>.witness.json`、`.log.jsonl` 里取这个人的 did:webvh 日志，逐条验（SCID、entryHash、签名、预轮换、见证人），挑规范的那一份，钥匙要在它现在的 `assertionMethod` 里（`src/webvh.ts`，移植 sibian-os 的 `lib/webvh.js`、`lib/didwebvh.js`）。以前只看「V0.2 收下过这把钥匙签的记录」，第 2 版的人一律接不上。
- `readFrom` 的第三个参数换成 `keyCheckOf(didLogs(corpus, files))`；验不过时回原因代码（`LinkRefusal`，README「升级的回答」）。
- 主机：`GET /.well-known/pol-upgrade/link/<旧身份号>`；报告里每个人那一行有 `refused`；交给设备的记录带上相关的人的 `id/did`。
- 设备：`linkStatus`；`carryOver` 先验自己这条 `v02/from`，验不过一条都不签，结果里写 `refused`（换钥匙以前留下的旧设备不再替人签）。
- 隐藏、删除的素材照 V0.2 的规矩：以前谁签的 `arc/mark { to: "hide" }` 都算，现在只认 V0.2 的 `arc.js`（`markable`）认的——名册快照带上 V0.2 自己算的 `items`（`scripts/export-roster.mjs`，用 V0.2 的 `facts-core`、`polis.js`、`arc.js`）；没有 `items` 时只认作者自己的，别人标过的记作 `undecided`，不再悄悄丢掉。没搬的素材在结果的 `left`、报告的 `leftOut` 和 `left` 里按原因列出；主机多了 `/.well-known/pol-upgrade/items`。`withheld` 的第二个参数从「切换时的协调者」换成 V0.2 的判定。
- 活动的时区不再丢：`ev/event` 照 V0.2 的 `ev.js` 逐个字段读，V0.3 `kinds/events.ts` 现在有位置的都带上（`tz`、`state`、`agenda`、`cover`、`tint`、`motif`、`crew`、`mods`、`guests`、`plan`、`approve`/`approveSince`、`tags`、`medal`/`frame`），没有位置的记进 `v02.cut`。素材带上 `about`、`desc`、`site`、`sharer`、`event`、`from`；标题就是正文第一行的笔记，正文里不再重复标题。`ev/seen` 写上 `event` 和 `how`。
- 正式机器能跑升级了：`deploy/zuchiangmai.com/layer.json` 有 `upgrade` 一行和它的配置（值 `V02_IMPORT_KEEP`、`V02_CITY`、`V02_ROSTER`，三个都空时这一行关着，填一半的 `render-layer.ts` 不收）；`deploy.sh --import-dry-run` 在数据副本上演一遍、取回报告；RUNBOOK 有「导入 V0.2 的数据」（备份 → 导出名册 → 副本上演一遍、两人读报告定去不去 → 真的导入 → 告诉居民 → 回滚）；`scripts/rehearse-release.sh` 用 V0.2 做的小城演一遍这一行。
- 测试用 V0.2 自己的代码做的一座小城（`test/fixtures/v02-city`）：两个迁到 did:webvh 的人，其中一个换过一次钥匙。

## 0.1.1 — 2026-11-19

- 服务 `upgrade` 的配置 `v02City` 可以空着（设备组合包的那一行就是空的）：空着时从城签的 `v02/roster` 读旧城号（`v02CityOf`）；城没签名册时 `carryOver` 报错，不瞎转。
- 设备一面的行进了 `pol-device` 组合包，页面的模块表也加上了；README「没做的」跟着改。

## 0.1.0 — 2026-11-19

- 新建：从 V0.2 升级到 V0.3 的方案（README.md）。
- 读和验 V0.2 的记录（JCS、第 2 版、第 3 版），对着 V0.2 的测试向量；分出 V0.2 不给别人看的。
- 三种新记录：`v02/record`（城担保的原样封存）、`v02/roster`（名册）、`v02/from`（新旧身份互指）。
- 转换：告示、活动、报名、签到、审核、常用地点、档案馆的链接和笔记、评论、名片。
- 主机面（`@pol/upgrade/host`）：封存、文件交给 blobs、名册、城的名字、照名册准入并授回角色；`/.well-known/pol-upgrade/` 给报告和每个人待签的原始记录。重跑不再签。
- 设备面（`@pol/upgrade/device`）：读本机 V0.2 的钥匙环和记录（只读）；`continueAs` 在本机算出 did:zu，另一台设备用同一把钥匙时认领已有的；服务 `upgrade` 的 `link` 签新旧互指，`carryOver` 验、转、以本人身份签，断网时留在本机，联网后送出。
