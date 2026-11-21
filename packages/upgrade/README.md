# @pol/upgrade：从 V0.2 升级到 V0.3

把一座城和城里的人在 V0.2（sibian-os）留下的数据带到 V0.3（pol），让 V0.3 在同一个地址上替换 V0.2，谁都不丢身份、不丢城里的身份、不丢自己写过的东西。

依据：zumind 0134（升级是一个独立的插件组合）、0139（迁移先做只靠记录的功能）、0141（城的钥匙签任命）、0143（数据权威在本人设备）、0159（城的读法按它代表的记录种类分开类型）；研究在 zumind `整理/2026-11-18-V0.2到V0.3的数据迁移-怎么做还缺什么.md`（下称「研究」）；设备一面的入口、查重和步骤表照 zumind `整理/2026-11-20-升级插件-设计.md`（下称「设计」）第三、四、五节。负责人把设计上的决定都交给了 agent，下面每一条决定都写了一句理由；它们是 pol 自己的做法（0110），不进 Zu 规范。

## 四条原则

1. **V0.2 的数据只读。** 主机只读 V0.2 落盘目录（`KEEP`）里顶层的 `*.jsonl`、`files/<64 位十六进制>`、`sites/<16 位十六进制>/<64 位十六进制>`（花园网站和名片的文件），和 `did/<SCID>.witness.json`、`did/<SCID>.log.jsonl`（V0.2 服务器存的 did:webvh 见证和日志，文件名是 46 位的 SCID），别的文件一律不打开（那里还放着 API 钥匙、`did/witness.key`、`did/city.key`）；浏览器里只读 `sibian-os-keys` 和 `sibian-os-<身份号前 16 位>` 两个库。什么都不改、不删。
2. **重跑结果一样。** 每条新记录的路径由 V0.2 的编号算出来，正文不含时间；已经有同样正文的路径不再签。同一份 V0.2 数据导两次，第二次一条都不签。
3. **不替作者签名。** V0.2 的一条记录只有它的作者能在 V0.3 重签。作者没来、或者这条记录不属于他自己，原样封存：城签一条 `v02/record`，正文里是 V0.2 记录落盘时的原始字节，旁边写明是城担保搬过来的。
4. **新身份由本人在自己的设备上建。** 旧钥匙签一句「我现在是 did:zu:…」，新身份签一条记录指回旧身份号，两头互指（PGP 的换钥声明、Mastodon 的 `movedTo` / `alsoKnownAs`）。主机从不替人建身份。

## 三种记录，看的人分得出

| 记录 | 谁签 | 看的人怎么认 |
|---|---|---|
| 原生的 V0.3 记录 | 本人 | 正文里没有 `v02` 字段 |
| 本人重签的 V0.2 内容 | 本人的 did:zu | 正文里有 `v02: { id, at, cut? }`：原记录的编号、原来的时间、截短或丢掉的字段；签名人有一条 `v02/from` |
| 封存的 V0.2 记录 | 城 | 类型是 `v02/record`，`by` 是城；正文里的 `raw` 用 V0.2 的规矩验得过 |
| 城对封存的读法 | 城 | 类型是 `v02-<类>/<种>`（它代表的那条记录的类型，类前面加 `v02-`：`ev/event` 的读法是 `v02-ev/event`），`by` 是城；正文里是作者升级后会签的那条（只读，作者自己签了就让位；V0.2 从别的平台收进来的活动，城自己再收进来以后让位给城签的那一条，指着它的报名、档案、录音和旧链接跟过去，`@pol/app-kit` 的 `kinds/v02.ts`） |

新的记录种类（pol 的默认，0110）：

| 种类 | 谁签，写给谁 | 键 | 正文 |
|---|---|---|---|
| `v02/record` | 城，写给城 | V0.2 的编号（`e` 的 SHA-256，64 位十六进制） | `raw`：原始字节；`type`、`author`（V0.2 身份号）、`at`（整数毫秒；不是整数的不写）、`tags`：落盘时在哪几个标签上；`check`：作者对得上的程度（`inception` 签名钥匙就是开户的那把；`host` V0.2 服务器收下时认了这把钥匙）；`files`：正文里提到、V0.2 存着的文件，写成 blob 引用 |
| `v02/roster` | 城，写给城 | V0.2 的城号 | 切换那天的名册：`members: [{ id, roles }]`。城凭它准入，它也是「还没升级的居民」的名单 |
| `v02-<类>/<种>`（城的读法，见下面「读法的类型」） | 城，写给城 | `asKey(作者, 类型, 键)`：三样的 SHA-256，64 位十六进制；读的人不拆它 | 城把封存读成 V0.3 的样子：`type`、`key`（作者升级后那条记录的类型和键；`type` 要和记录头的类型对得上，对不上的读的人不认）、`author`（V0.2 身份号）、`at`（那条 V0.2 记录的毫秒）、`body`（作者的设备会签的正文，带 `v02: { id, at, cut? }`）、`from`（V0.2 编号）；活动还有 `listed`：切换时 V0.2 的日历上有没有它。正文里要人的 DID 的地方一律写替身 `did:v02:<V0.2 身份号>`，升级了的人也一样，所以每次跑出来都一样，读的人自己换 |
| `v02/link` | 城，写给城 | 旧身份号 | `{ id, did }`：城说这个 DID 接续了这个旧身份，依据是那条验得过的 `v02/from`（两条都验得过取最早的）。应用验不了 `v02/from` 里旧钥匙的声明，照形状认会被人抢先冒领，所以应用只认这一条 |
| `v02/from` | 本人的 did:zu，写给城 | V0.2 身份号 | `id`：旧身份号；`statement`：旧钥匙签的一句 V0.2 第 2 版记录 `id/successor { did }` 的字节。旧钥匙是开户那把（`inception`），或者这个人的 did:webvh 现在认的那把（`did`，见下面「迁到 did:webvh 的人」） |

`v02/record` 的 `raw` 超过 900 KB 时放成一个 blob（`rawFile`），不放在正文里：Zu 的正文最多 1 MiB。

### 读法的类型（zumind 0159）

一条读法的类型，是它代表的那条记录的类型在类前面加 `v02-`（`records.ts` 的 `asTypeOf`；读的一头是 `@pol/app-kit` `kinds/v02.ts` 的 `asTypeOf`、`standsFor`）：

| 它代表的记录 | 读法的类型 |
|---|---|
| `ev/event`、`ev/join`、`ev/seen`、`ev/hosts`、`ev/ok`、`ev/review`、`ev/places` | `v02-ev/event`、`v02-ev/join`…（`v02-ev/*` 是全部旧活动记录） |
| `arc/item`、`arc/file`、`arc/comment` | `v02-arc/item`、`v02-arc/file`、`v02-arc/comment` |
| `tape/take`（一段录音一条，转写稿和译文是它写着的文件） | `v02-tape/take` |
| `site/card`、`site/page`、`site/index` | `v02-site/card`、`v02-site/page`、`v02-site/index`（`v02-site/*` 是一个人的名片、花园的页和网站的文件表） |
| `garden/name` | `v02-garden/name` |
| `pod/show`、`pod/episode` | `v02-pod/show`、`v02-pod/episode` |
| `notice/post` | `v02-notice/post` |

理由：设备按类型向主机要记录（zumind 0158），应用要哪几种就取哪几种。活动应用取 `v02-ev/*`，名字只取 `v02-site/card`，花园取 `v02-site/*`，都不用把录制的文字稿取回来；主机的花园（`packages/garden/src/host.ts`）只读 `v02-garden/name` 和 `v02-site/index`。Zu 的类可以带连字符、最多 32 个字符（`specs/path.md`「Type Syntax」），所以有读法的记录，类最多 28 个字符。

读法的其余不变：城签、写给城、键不透明、正文照旧。封存 `v02/record`、名册 `v02/roster`、接续 `v02/link` 不变。

0159 以前读法都是同一个类型 `v02/as`。按那时的格式导入过的城（只有预览站），升级再跑时搬一次（主机一面第 6 步）：在新类型下签出读法，再由城把旧的 `v02/as` 逐条删除（同一路径上签一条正文为空、跟在它后面的记录，主机丢掉旧正文，`specs/record.md`「Updating and Removing」）。

## 搬什么，按什么规矩

### 主机一面（`@pol/upgrade/host`，只在配置里打开时跑）

按顺序分几遍，每遍都可以重跑：

0. **城的钥匙和 Social Layer 登录**（`src/carry.ts`；各由一个配置字段打开，空着就不带）。V0.2 把这两样存在落盘目录里，不在记录里：
   - `keys`：V0.2 的 `cities/<城号>.json`，城自己的服务商钥匙 `{ deepseek?, soniox?, openrouter?, justoneapi? }`。DeepSeek 存成 `ai` 读的那一项，Soniox 存成 `stt` 的；OpenRouter、justoneapi 还没有服务读，照原名存着，等以后的服务。存进主机的 `svc-keys/<城的 DID>.json`（`@pol/host` 的 `cityKeys`，`0600`），和协调者在大使馆配的同一处；某一项主机那边已经有了就不动，所以协调者在 V0.3 里换过的不会被盖掉，重跑什么也不改。带过来的一项当场生效：发 `svc/key`，那一行的服务换上它，不等重启。
   - `sola`：V0.2 的 `sola/<城号>.cred.json`，城在 Social Layer 的登录。存成主机 `sola` 一行的样子（`sola/<城的 DID>.json`：`{ token, account: { id, name }, at, broken: false }`，`name` 取 V0.2 的 `name`，没有就取 `nickname`，`at` 是秒的换成毫秒；V0.2 的 `by`、`host` 没处放），只在主机还没登录这座城时带。和 `keys` 分开开：演练的站不该拿着真的登录（会把测试的活动发出去），正式站要。
   - `prepared`：V0.2 运营者替人预备的花园所在的目录（V0.2 的 `SIBIAN_PREPARED_GARDENS`，在 `KEEP` 之外，每个 `<身份号>.json` 是 `{ owner, title, html, site, publication? }`，`src/prepared.ts`）。V0.2 在 `/@<号>/` 显示过的（有 `publication`，本人在基线之后没有发过文件到齐了的根花园），照本人的花园带过来，替掉本人自己的根花园：一页一条 `site/page`、一条 `site/index`，城签读法，`v02.by` 是本人，`v02.id` 是那次发布的号（zumind 0169）。本人升级时，设备向主机要（`/.well-known/pol-upgrade/prepared/<旧身份号>`），照同一个 `v02.id` 自己签，换掉城的读法；问不到主机时这一遍不签根花园，等问得到再签，免得本人旧的花园盖在预备的上面。每个读得出的文件（发布了的、没发布的、本人后来自己发了花园的）都原样存进主机数据目录的 `upgrade/prepared/`，一个不丢。目录写了却不在，导入报错。报告的 `prepared` 写读到几个、带过来几个、本人自己的在后所以不带的是谁（`ownFirst`）、存下几个（`kept`）、拒收几个。

   写了路径而文件不在、不是 JSON、里面的值不是钥匙（有空格或过 500 字），这一行加载时就报错，只说是哪个服务商，不说值。钥匙和令牌不进日志、不进记录、不出现在回答里；报告的 `serviceKeys` 按主机存的名字写每一项 `carried`（主机存的就是 V0.2 的这一把，这一次或以前带的）、`kept`（主机已有另一把）、`none`（V0.2 没有），`solaLogin` 写 `carried` 或 `kept`；字段空着时是 `null`。

1. **读和验。** 读 `KEEP/*.jsonl`，每行照 V0.2 的规矩验（JCS、第 2 版 Ed25519、第 3 版 `eddsa-jcs-2022`），按编号去重，记下每条在哪几个标签上。验不过的不搬，记进报告。
2. **分出不公开的。** V0.2 服务器不给别人看的，V0.3 也不公开（V0.3 没有非公开记录，0029）：
   - `me:` 标签上的（短名 `id/handle` 除外：V0.2 对谁都答一个人叫什么，`/hub/_name`、`/@名字`）、`id/sealed`、`id/index`、只给自己的几种（`link/know`、`name/pet`、`os/*`）、`site/draft`、`health/*`；
   - 写了 `hold` 的（黑客松公布前的分数等），开没开都算；
   - 档案馆里不公开的素材（V0.2 的 `arc.js` 算出来 `private`：`private: true`，或作者最新一条 `arc/mark` 是 `mine`），和改它、评它、连它的；
   - 删掉的素材（V0.2 的 `arc.js` 算出来 `state` 是 `drop`：只认 V0.2 的 `markable` 许可的人签的 `arc/mark`），和改它、评它、连它的；
   - 名册里没有 V0.2 对素材的判定（旧的导出）时：作者自己删的照删；别人签的删除这里判不了（要看当时谁在任），记作 `undecided`，也不进封存（宁可不公开）。

   这些只留在 V0.2 的落盘目录里，报告里只记条数和原因。
3. **封存。** 其余每条，城签一条 `v02/record`。正文里提到的文件（一个 64 位十六进制的字符串，正好是 `KEEP/files/` 里的一个文件名，字节的 SHA-256 也对得上）写成 blob 引用，字节从落盘目录交给主机的 blobs。V0.2 的文件名就是 SHA-256，blob 的 CID 直接算出来。
4. **名册。** 城签一条 `v02/roster`。名册是切换那天用 V0.2 自己的代码导出的快照（见下面「名册快照」），不在 V0.3 里重写一遍 V0.2 的管城规矩。
5. **城自己的。** 城还没签过名字（`pol/city`）时，照 V0.2 城最新的 `polis/edit`（没有就是 `polis/found`）的名字签一条。运营者在 `cities` 一行写了名字的，以运营者的为准（那一行每次启动都核对）。V0.2 城的介绍、标志（`polis/logo`）、自己的服务器（`polis/home`）、门口的短名（`polis/open` 的 `slug`）V0.3 没有地方放（`pol/city` 只有名字，主机的配置里也没有），不搬；报告的 `cityNotCarried` 写出 V0.2 的城说过哪几样。门口的公开（`polis/open` 的 `on`）pol 有地方放了（城的名片 `listed`，zumind 0153），但升级还不搬：V0.2 的城默认不在门口，pol 默认公开，升级来的城要不要照 V0.2 保持不公开，待负责人定。
6. **城的读法。** 封存以后，城把整份封存当每个 V0.2 身份都升级了那样跑一遍转换（下面「每一类」的规矩，不公开的、隐藏的、删掉的照样不算），每一条签一条读法，类型是 `v02-<类>/<种>`（上面「读法的类型」）。作者不分是不是居民（Social Layer 自动收入的钥匙签的活动也在里面）；名片是每个写过名字的人的，不只名册上的。理由：V0.2 的日历第二天还要是那个样子，可作者没升级以前谁都不能替他签（原则 3）；城只说「我的封存读出来是这样」，应用只读着显示，作者自己签了（同一类型、`v02.id` 相同的真记录）就不再显示这一条。重跑：正文一样的不签，正文变了（比如名册多了 `listed`）在同一个键上换成新的；以前签过、这次没算出来的留着，报告里记 `stale`。城里还有 0159 以前的 `v02/as` 时搬一次：这一遍算出来的读法在新类型下收下了（键和旧的那条相同），才删旧的那条；这一遍没算出来的旧条目，先照它正文里的 `type` 原样签到新类型下（也算 `stale`），再删旧的；正文读不成一条读法的（没有 `type`）本来就没有应用读得出，直接删。新类型下没收下的，旧的那条留到下一次跑。旧条目和新读法正文相同时是同一块正文，删旧的那条不会丢掉它，也不会丢掉它提到的文件。重跑时旧路径上都已经是删除，一条都不签。
7. **默认应用。** V0.2 不签记录就装着的应用（自带的：清单没写 `default: false` 的；城设的默认安装：`polis/default` 和精选，照 V0.2 自己的 `polis.js` 算，在名册快照的 `defaults` 里），pol 也带着同名应用的（`market/<名字>`），城签一条 `app/default { app, ok: true }`，路径是 `appId("pol", 名字)`。那个路径上已经有人签过 `app/default`（城自己、协调者，`ok` 是真是假都算）就不签：后来的选择算数，重跑也不签。设备上什么都没装的人，工坊照旧经 `applyDefaults` 装上。V0.2 的默认应用 pol 没有的（大厅、身份、服务这些）记在报告的 `defaultsNone`。
7a. **Social Layer 不要的。** V0.2 的审核人删掉的（名册快照的 `trashed` 里、从 Social Layer 收进来的活动，看它的 `src`）和跳过的（`sola/skip`；名册快照有 `sola` 时只算 V0.2 算数的那几条，没有时每一条都算，宁可不收）Social Layer 活动，城各签一条 `sola/skip`（键是那边的编号，正文 `v02: { id, at }` 指着依据的那条 V0.2 记录）。删除时勾了「同系列之后的一并删除」（最新一条 `polis/trash` 带 `series: true`）的，正文再带 `series`（那边的系列编号）。理由：V0.2 的自动收入把收过的（删了的也算）、跳过的都当处理过了，V0.3 的封存不算收过，不签这一条，切换以后自动收入会把它们再收回来。城签的 `sola/skip` 和在任的人签的一样算（主机的 `sola-intake.ts`、`market/sola`）。重跑不签；报告的 `skips` 写各几条。
8. **准入。** 一个人在 V0.3 申请入城（`city/role` 的 join；升级时由他的设备以他的钥匙自己签，见设备一面第 6 步），他有一条验得过的 `v02/from`（钥匙怎么认见下面「迁到 did:webvh 的人」），旧身份号在名册上：城签准入（键 `admit-<join 的 CID 末 16 位>`，和开放准入同一个键，谁先签都只有一条），再按名册授他原来的角色（键 `v02-<角色>-<旧身份号>`，每人每个角色一辈子只签一次：之后他自己辞去、协调者投票让他卸任，都照旧算数）。规范许城这样做（specs/city.md 规则 2）。
9. **等本人签的。** 剩下的（本人的告示、活动、报名、素材……）不由城签。主机在 `/.well-known/pol-upgrade/v02/<旧身份号>` 交出这个人的、公开的 V0.2 原始记录，本人的设备自己验、自己转、自己签。

验不过的 `v02/from` 不准入，原因的代码在 `/.well-known/pol-upgrade/link/<旧身份号>` 读得到（见「升级的回答」），下一次跑的报告里也写在这个人那一行的 `refused` 上。

**一个旧身份只对应一个 did:zu。** 一个旧身份号有了成立的连接以后，别的 DID 再送这个旧身份号的 `v02/from`，主机在交付时就拒收（`deny`，在 `records/check` 里判，旧钥匙的那一句验不验得过都一样）；已经连上的那个 DID 重送自己的照收。成立的连接是哪个 DID、哪把钥匙签的，在 `pol-upgrade/link/<旧身份号>` 的回答里。原来的做法是两条都收、只认最早的一条，第二个 DID 照样被建出来；现在设备在新建以前先问城（设备一面第 2 步），主机这一道拦的是同时动手的两台设备。主机还在读 V0.2 的数据时（刚启动的那一会儿）迁到 did:webvh 的人的连接还认不出，这一道对他们要等读完才生效。

城签的只有这几样：`v02/record`、`v02/roster`、读法（`v02-<类>/<种>`，和对旧的 `v02/as` 的删除）、`v02/link`、`pol/city`、`app/default`、`sola/skip`、准入和名册上的角色（`city/role`）。

### 设备一面（`@pol/upgrade/device`、`@pol/upgrade/model`、`@pol/upgrade/client`）

升级在设备上的全部都在这个包里（0134）：认出旧身份（`src/old.ts`、`src/oldKey.ts`）、判断去向（`src/continuity.ts`）、旧钥匙和 did:zu（`src/identity.ts`）、服务 `upgrade`（`src/device.ts`）、步骤表（`src/model.ts`）、交给界面的那一份（`src/guide.ts`）和界面本身（`src/client/`，见下面「界面」）。`old.ts` 和 `continuity.ts` 原来在外壳的 `apps/web/src/identity/`。身份这一侧（目录、本站的钥匙库）由外壳的身份插件交出（`packages/client/ui-identity/src/wire.ts`）；外壳里不再有升级的页面。

1. **认出旧身份。** 两个入口，之后是同一条路：
   - **钥匙库**（`listOld`、`findOld`）：这台设备上有 V0.2 的钥匙环（同一个域名，`sibian-os-keys`）。第 1 版钥匙环存的是恢复密钥 S，也就是开户的那把 K₀；第 2 版存的是签名钥匙 Kⱼ。
   - **旧版恢复密钥**（`parseOldKey`）：换了设备、清过浏览器、换了网址的人，粘贴 V0.2 给他的那一串：`sibian-key-1:` 加 base58（32 字节种子 ‖ SHA-256(`sibian-key-1:` ‖ 种子) 的前 4 字节）。空白不算，前缀可以不写；person-os 的备份码（`PC` 开头 52 个字）是同一粒种子，也认。读法照 V0.2 自己的 `src/lib/did.js`。认得出就是第 1 版钥匙环里的那个旧身份 `{ id, privateKey: { type: "seed", seed } }`，旧身份号由 K₀ 算出；认不出给原因：`empty`（没填）、`not-old-key`（不是这种密钥）、`checksum`（有一位字符不对）。种子只在内存里用，不存、不进日志；连接签完就放掉。没换过签名钥匙的人，走这个入口和走第 1 版钥匙环得到同一个 did:zu。
2. **查重。** 新建以前先问城（`find`）：城把这个旧身份连到哪个 DID、那条 `v02/from` 是哪把钥匙签的（`pol-upgrade/link/<旧身份号>`），主机上有没有本机这把钥匙签的 `v02/from`，本机核对过的又有哪些。`choose` 照答案定：
   - 城连到的那个 DID，`v02/from` 不是本机这把钥匙签的：`taken`，什么都不建。这个旧身份已经有新身份了，本人用新版的登录进去（扫码，或新版恢复密钥）。城的话在先：这把钥匙以前自己签过连接（换钥匙以前留下的旧设备）也一样。
   - 本机核对过一条这把钥匙签的 `v02/from`：`same`，沿用那个 DID（目录确认钥匙还在它名下；不在了是 `moved`）。
   - 城回答了、没有：`new`。
   - 城连不上、还说不了（主机在读 V0.2 的数据），或者说有而本机还没核对上：`wait`，不建。两台设备都断网各建一个，就成了两个人。
3. **建身份。** 新的 did:zu 的 Zu 签名钥照旧（第 2 版用 Kⱼ，第 1 版和旧版恢复密钥用从 S 派生的 K₁，和外壳原来的 `upgrade.ts` 一样），轮换钥是新的 P-256，是新版的恢复密钥，由身份那一侧给本人看、让本人存（步骤表只说建了新身份）。did:zu 由创世操作算出来；操作先交给目录，再留钥匙。
4. **两头互指。** 旧钥匙签 `id/successor { did }`（第 1 版用 K₀ 签，第 2 版用 Kⱼ 签），新身份签 `v02/from` 把它装进去（`link`）。`linkStatus` 问本城的主机认没认，不认的给原因代码。
5. **名字。** 城的读法替原主人留着他的旧短名（`id/handle`），城说了谁接续这个旧身份（`v02/link`）以后归那个 DID。设备等到名字的持有人不再是替身，就自己取回（`takeName`：一条 `garden/name`，正文和 `carryOver` 会签的一样，等主机回答）。旧短名在新版里被别人先取走的、原来没有短名的，等本人给一个（`setName`）；断网时给的先记在本机，联网后由城确认。
6. **入城和职务。** 连接被城认下、旧身份在名册上、本人还不是居民：设备以本人的钥匙签入城申请（`join`：一条 `city/role`，接在治理链最新一条后面，和护照签的一样），不用去护照；城照名册准入、恢复角色（主机一面第 8 步）。城不替他签，规范要的是本人的申请。本人自己离开过的、申请还在等的不再签；名册上没有的人不替他申请。治理记录要主机当场回答，断网时不留，联网后自己签。
7. **转和签。** 读本机的旧记录库，加上主机交出的（联网时），只收验得过、作者是自己的，跑转换，先用这些记录里的证据（V0.2 的 `id/did`）验自己这条 `v02/from`：验不过的（比如换钥匙以前留在旧设备上的 K₁）一条都不签，`carryOver` 回 `refused` 和原因代码。验得过的经 `ctx.store.write` 以本人身份签。断网时记录留在本机的队里，联网后自己送出（0143）。指向别人记录的（报名指着别人办的活动、评论指着别人的素材），要等那个人也升级了才知道新的路径：先跳过，下次再跑时补上。
8. **等职位的。** Social Layer 自动收入的授权（`sola/auto`）和它靠着的订阅（`sola/follow`）只认签的那一刻是策展人或协调者的人签的（zumind 0152）。升级的那一刻本人多半还没入城，城还没恢复他的角色，这时签下去的两条永远不算。所以设备先不签这两条，留在 `carryOver` 结果的 `forOffice` 里，看着 `ctx.city`：城照名册准入、恢复角色（第 6 步），设备一收到这些治理记录就当场签（签的时刻不早于城给他职位的那一刻，设备的钟比主机慢也算数），不用谁再去策展里打开；页面当时没开着的，下次打开时 `carryOver` 再跑一遍签上。断网时照设备上已有的城的治理记录判，还没拿回角色的一样留着。城一直没把这个职位还给他的（名册上他已经卸任），这两条一直不签，主机的报告在他那一行的 `office` 写着条数。以前的版本在他还没拿回角色时就签过的，那几条不算，不当已经签过：拿回角色时照样再签一次。

#### 先看再做

`preview(旧身份号)`（主机的 `GET /.well-known/pol-upgrade/person/<旧身份号>`）在动手以前说城知道什么，访客也能问：

| 字段 | 意思 |
|---|---|
| `name` | V0.2 里的名字（名片的） |
| `member`、`roles` | 在不在名册上，原来的角色 |
| `records`、`waiting`、`office` | 要重签几条；其中等别人升级的、等本人拿回职位的各几条 |
| `handle` | 旧短名，和它依据的那条 V0.2 记录（`{ name, id, at }`） |
| `link` | 连没连上、连到哪个 DID（同 `pol-upgrade/link/<旧身份号>`） |

#### 步骤表

`ctx.upgrade.model({ city, submit, isCurrentKey, keep, … })` 给出这台设备在这座城的步骤表（`src/model.ts`，类型从 `@pol/upgrade/model` 取），照前端质量标准第三节只交两样：

- **源**：`getSnapshot()` 和 `subscribe(listener)`。两次变化之间 `getSnapshot()` 是同一个对象。
- **动作**：`begin(old)`（从钥匙库的一项或 `parseOldKey` 的结果开始，或接着走）、`setName(name)`、`resume()`（每次打开页面调一次）；做不了抛中文句子。另有 `preview(旧身份号)`。

快照：旧身份的号和名字（`old`）、结果（`outcome`：`new` 新建了、`same` 沿用别的设备建的、`taken` 已有别的钥匙的新身份所以没建、`wait` 现在说不了所以没建）、是不是正在跑（`busy`），和按序的几步，每步 `{ id, state, detail, at }`，`state` 是 `waiting`、`running`、`done`、`failed`、`offline`：

| 步 | 做什么 | `detail` |
|---|---|---|
| `identity` | 查重、建或沿用 did:zu、两头互指 | `did`、`made`（这台设备新建的，恢复密钥要存）、`link`（`unsent`、`sent`、`linked`、`refused` 带 `code`）、没做完的原因 `why`（`offline`、`unchecked`、`other-key`、`moved`、`old-key` 要再给一次旧钥匙、`error`） |
| `name` | 取回旧短名，或者等本人给名字 | `name`、`old`（旧短名）、`why`（`link` 等城认下连接、`none` 没有旧短名、`taken`、`bad`）、`tried` |
| `standing` | 入城和职务：等城 → 居民、角色恢复 | `member`、`expected`（名册上的角色）、`resident`、`roles`（现在的）、`given`（城还回来的）、`asked`、`left`、`refused` |
| `records` | 重签本人的记录 | `written`（一共签了几条）、`total`、`waiting`（等别人升级的）、`last`（这一趟签的）、`turnedDown`、`refused` |
| `intake` | 只有带 Social Layer 授权或订阅的人才有：等职位 → 签了 | `signed`、`total` |

规矩：

- **表存在本机。** `ctx.data`，类型 `upgrade/steps`，键是城的 DID（这一行的授权里有），每次变化都写；重开页面从停的地方接着走。表里没有任何钥匙：钥匙库用到时再读，粘贴的旧版恢复密钥关了页面就没有了，连接还没签的要本人再给一次（`why: "old-key"`）。换了人（退出、换身份）表就丢掉；升级时还没有这张表的人（早先的版本升的、在别的设备上升的），`resume()` 照本机那条 `v02/from` 补一张。
- **每一步重做结果不变。** 每一步先看已经成立的（本机的钥匙、本机的记录、城的话），再决定做不做；跑两遍不多建身份、不多签一条。
- **断网停住，联网接着。** 要城回答的那一步连不上时写 `offline`；连接回到「通」、城准入或还职位的治理记录到了本机，表自己再走一遍（服务听 `link/state` 和 `store/batch`，一批记录只走一遍）。城的话还在路上、又没有记录会来通知的（连接认没认、旧短名归没归，或者主机还在读 V0.2 的数据），隔一会儿再问，间隔从 1 秒加倍到 30 秒，连着问二十分钟左右还没有就停下，下次打开页面或连接、治理记录有变化时再问。
- **入口越少越好，引导只有一条。** 钥匙库和旧版恢复密钥之后是同一张表。

#### 界面

升级的界面是这个包自己的界面插件（前端质量标准第 1 条），在 `src/client/`：`@pol/upgrade/client` 导出 `inject`、`apply`，是组合包 `pol-page` 里的行 `upgrade-ui`。它是一页，地址 `/upgrade`，旧版恢复密钥在 `/upgrade/key`。这一行没有桌面图标，工坊里也不列。

**交给界面的是什么。** `src/guide.ts` 的 `upgradeGuide(步骤表, { olds })`，还是「源加动作」：

- 源的快照是步骤表的快照原样，旁边多一项 `found`：本人可以接着做的旧身份，先是钥匙库里的（V0.2 当时开着的那个在前），再是旧版恢复密钥读出来的那一个（`typed`）。每项只有身份号、名字和城的预检（`preview`）；钥匙库读出来以前是 `undefined`。钥匙库在界面第一次订阅时才读，预检在这时问；城当时答不了的，以后每次有界面订阅时再问。打开页面不推步骤表：步骤表由外壳启动时的 `resume()` 接着走，连接恢复、治理记录到了自己再走。
- 动作：`readKey(文字)`（读旧版恢复密钥，回身份号，或 `empty`、`wrong`）、`begin(身份号)`、`setName(名字)`。
- 钥匙不过界面：快照里没有任何钥匙，`begin` 只收身份号，签名用的东西留在对象层。读出来的旧版恢复密钥只在内存里，关了页面就没有；这时步骤表停在 `why: "old-key"`，页面再要一次，读到同一个旧身份就自己接着走。

**怎么挂上去。**

1. 外壳的身份插件起来时问这一行要步骤表（`packages/client/ui-identity/src/wire.ts` 的 `upgradeSteps` 调 `ctx.upgrade.model(...)`）。服务在这时做出 `guide`，由这一行自己的一个小插件（名字叫 `upgrade`，`guide.ts` 的 `GUIDE`）提供成服务 `model.upgrade`（`guideModel`：快照是源 `guide`，加 `readKey`、`begin`、`setName` 三个动作），照 DeepSeek Harness 的插件提供对象层服务的做法。卸掉这一行，小插件跟着卸，服务没了，界面插件自己停，页面和下面两个入口一起消失。
2. 界面插件（`src/client/index.ts`）`inject` 这个服务，把页登记进 `main`，键是 `upgrade`。页外面包一层 V0.2 的盒子 `.ui-root.v02`（页面的底样式在里面），换语言整个重画，和它还是旧视图时一样。
3. 界面插件自己登记地址 `/upgrade` 和 `/upgrade/key`（`ctx.layout.page`，键就是 `upgrade`，`/upgrade/key` 给页的 `sub` 是 `"key"`），由它在 `main` 里键为 `upgrade` 的那一项画；这一行没起来或卸了，这两个地址跟着没有，是「找不到这一页」。页拿到钩子 `useGuide`（快照）、三个动作、标准的 `go(地址)` 和 `sub`（`""` 或 `"key"`）。

**从哪里进来。** 三处，都看 `ui.has("upgrade")`：

- 这台设备上没有身份、钥匙库里有旧身份：欢迎页把地址换成 `/upgrade`（不多留一条历史）。从这一页点「返回桌面」回来的人看到的是普通的欢迎页。
- 登录页的第三项「我有旧版的恢复密钥」到 `/upgrade/key`。
- 中途离开以后直接打开 `/upgrade`。

**画哪一屏只看地址和快照**（`src/client/guide.tsx` 的 `screenOf`），不看之前点过什么，所以换一天再打开，看到的就是升级停在哪：

| 屏 | 什么时候 | 文件 |
|---|---|---|
| 输入旧版的恢复密钥 | `/upgrade/key`；或在 `/upgrade` 而这台设备上什么旧身份都没有；或步骤表在等旧钥匙（`old-key`） | `key.tsx` |
| 升级你的身份 | 有旧身份、还没有结果，或结果是 `wait`（卡片下写原因）。一张卡片一个旧身份，各有自己的按钮 | `identity.tsx` |
| 名字 | 结果是 `new`、`same`，名字那一步在等本人给（`none`、`taken`、`bad`） | `name.tsx` |
| 正在迁移 → 迁移完成 | 结果是 `new`、`same`：一步一行，全做完时同一页换成「迁移完成」 | `migrate.tsx` |
| 这个身份已经升级 | 结果是 `taken`：登录页的两种方式 | `taken.tsx` |

新建了 did:zu（`identity` 的 `made`）而页面开着时，视图转到身份那一侧现有的恢复密钥三屏（`/new/key`），存完外壳回到 `/upgrade`。「进入桌面」一直能点，迁移在后台接着走。

**规矩。** 组件只拿 props；步骤表只经登记给的钩子 `useGuide` 读；给人看的字都过 `t()`：延续页原有的句子留在 `pol-identity`，新句子在 `pol-upgrade`，V0.2 已有的词用 V0.2 的域；模型抛出来或写在某一步里的句子按 `upgrade` 域查（`packages/ui/src/locale/l10n/added.json`）。样式在 `upgrade.css`：页面、顶栏、按钮用外壳登录页的类，颜色、圆角、字体用城的变量；唯一不是变量的颜色是 Zuzalu 徽标的底色（`--upg-brand`），只用在进度和「迁移完成」的对勾上。徽标 `zuzalu.png` 原样显示，在「升级你的身份」和「迁移完成」各出现一次。动效只动 transform 和 opacity，全部写在 `prefers-reduced-motion: no-preference` 里：各块依次进来，状态变了弹一下，本人的印纹从卡片走到顶栏，重签的条数数上去，填错的密钥轻轻晃一下。

### 每一类

「本人」指 V0.2 记录的作者升级以后的 did:zu。

| V0.2 | V0.3 | 谁签 | 规矩 |
|---|---|---|---|
| `polis/found`、`join`、`admit`、`coord`、`curator`、`inviter` 等 | `city/role` | 城 | 不回放旧链；照名册快照，在本人申请入城时准入、授角色 |
| `polis/edit`、`polis/found` 的名字 | `pol/city`（键 `card`） | 城 | 城还没有名字时签一次 |
| `notice/post`（撤回过的不算） | `notice/post` `{ text }` | 本人 | 有 `notice/off` 指着它的不搬；读的时候仍只认在任协调者签的 |
| `ev/event` + 作者自己的 `ev/edit`、`ev/state` | `ev/event` | 本人（活动的作者） | 只搬属于这座城、范围是公开的；删除了的不搬：作者删的（`ev/state` 的 `removed`），和城里能审的人删的（`polis/trash`，V0.2 哪里都不显示它们；照名册快照里 V0.2 自己算的 `trashed`，快照里没有时，最新一条 `polis/trash` 说删了就不搬，不管谁签的，宁可不搬），指着它们的报名、审核也不搬；开始、结束、取消写进 `state`（取消的还写 `cancelled`）；没有结束时间的照 V0.2 算成开始后 3 小时；标题过 80 字、地点过 120 字的截短，记在 `v02.cut`。照 V0.2 的 `ev.js` `apply` 逐个字段读，V0.3 的 `kinds/events.ts` 有位置的都带上，意思不变：`tz`（V0.2 没写的是 `UTC`，照写）、`agenda`（讲的人 `by` 换成他的 did:zu，还没升级的只留名字、记 `agenda`）、`cover`（V0.2 素材的编号）、`tint`、`motif`、`crew`、`mods`、`guests`（换成 did:zu，没升级的先不写、记下）、`plan`、`approve`（`approveSince` 是打开它的那一刻）、`tags`、`medal`、`frame`。从别的平台收进来的一场带上 `src`（照 V0.2 的 `cleanSrc`：来源、那边的编号、地址、组、那边的主办、取的时刻、组号、系列；只看活动自己那条记录）、`srcHosts`（照 `cleanSrcHosts`，最多 8 位）、`image`（那边的封面地址，https），状态跟着那边改的写 `stateFrom`；没有 `src` 的活动 V0.2 不认 `image`、`srcHosts`，丢掉记在 `v02.cut`，`src` 读不出来的也记。V0.2 只在签的那一刻能审这座城的人、授权中的自动收入钥匙签的 `src` 才认，V0.3 的 `kinds/events.ts` 照写的认：这里不重判，照写的带。替居民录的 `host` 要看当时的职务，不带，记在 `v02.cut`。别的主办的改动不算（只有作者能重签） |
| `ev/join`、`ev/leave` | `ev/join`（键是活动的新引用） | 本人 | 每人每场最新的一条是报名才搬；活动的作者还没升级的先等 |
| `ev/check`（作者签的，撤销的不算） | `ev/seen`（键 `<活动键>~<到场的人>`；正文 `event` 是活动的引用，`how` 带门票的是 `scan`，不带是 `manual`） | 活动的作者 | 活动作者和到场的人都升级了才搬；门票没有再验 |
| `ev/hosts` | `ev/hosts`（键是活动的新引用；正文 `hosts` 是 did:zu，最多 100 位） | 本人（签名单的人） | 每人每场最新的一条；活动作者还没升级的先等；名单上还没升级的人先不写、记 `hosts`。算不算数（首位主办在名单上时签的，或者签的那一刻能审的人签的）在读的地方判 |
| `ev/ok` | `ev/ok`（键 `<活动的新引用>~<那个人的 did:zu>`；正文 `event`、`who`、`ok`，不通过带 `why`） | 本人（签的主办） | 每人每场对每个人最新的一条；活动作者和那个人都升级了才搬；`why` 照 V0.2 的 `whyOf`：超过 200 字的当没写。算不算数（签的那一刻是主办）在读的地方判 |
| `polis/review` | `ev/review`（键是活动的新引用） | 本人（审的人） | 每人每场最新的一条；活动作者还没升级的先等。读的时候仍只认现在在任的 |
| `polis/places` | `ev/places`（键 `list`） | 本人 | 本人签的最新一条 |
| `arc/block`（`link`、`text`）+ 作者的 `arc/edit` | `arc/item`（`link` 或 `note`） | 本人 | 只搬在本城标签上的、公开的、没有隐藏的。隐藏、删除照 V0.2 的 `arc.js`（名册里的 `items`）：别人签的 `arc/mark`，V0.2 的 `markable` 不许的不算；没有 `items` 时只认作者自己的，别人标过的记作 `undecided` 先不搬。链接带上说明（V0.2 链接的 `body` 是 V0.3 的 `about`）、卡片的 `desc`、`site`；笔记的标题就是正文第一行的，正文里去掉这一行，不说两遍；分享者（`sharer`）是城里的人的换成 did:zu、是名字的照写；作者放进某一场活动的（`arc/connect` 指着活动），写 `event`；用别的素材做成的，`from` 写那几件的新引用；链接的预览图没有 V0.3 文件可指，记 `pic`。没搬的每一件记在结果的 `left` 里，写明是 `hidden`、`private`、`dropped` 还是 `undecided`；主机的报告按原因计数（`leftOut`）并列出每一件（`left`）。录音、图片、文件见下面两行；问答、图文稿没有对应的种类，不搬 |
| `arc/block`（`image`、`file`）+ 作者的 `arc/edit` | `arc/file`（`image` 或 `file`） | 本人 | 和链接、笔记同一套规矩（本城标签上、公开、没隐藏，说明 `about`、分享者、放进的活动、`from`）。字节按 CID 写（`blobCidOf(V0.2 的 SHA-256)`）；`KEEP/files` 里有这个文件时带 `blob`。V0.2 整张写在记录里的图（`src` 是 `data:`）按字节算 CID、带 `blob`，城的读法签完以后主机把字节存进 blobs。文件取 V0.2 `deckFiles` 认的第一份 PDF、PPTX，它的首页图是 `cover`。字节不在的照样读得出，界面照 V0.2：图不出、文件「无法预览」 |
| `tape/take` + 录的人的 `tape/part`、`tape/text`、`tape/fix`、`tape/mark`、`tape/who`、`tape/end`；能补转写的人的 `tape/text`、`tape/tr`、`tape/flip` | 一段录音一条 `tape/take`，加几个文件（`@pol/app-kit` 的 `kinds/tape.ts`；负责人 2026-11-21：「一段录音 = 一条签名记录 + 几个文件」）：段（`parts`）、标记（`marks`）、说话人的名字（`speakers`）、图文稿的翻页（`turns`）写在记录里；V0.2 显示的转写稿是一个 JSON 文件（`text`），每种语言的逐句译文各一个文件（`translations`），记录里写它们的 CID 和 `blob`。录音素材（`arc/block` 的 `audio`）是 `arc/item` 笔记，键 `tape-<录音键>`，和录制收入档案馆的一样 | 本人（录的人） | 照 V0.2 的 `lib/tape.js` `tape` 读：只认录的人签的段、标记、改字、名字、录完；转写、译文、翻页另认 V0.2 `mayFill` 的人（这一场的主办、记录员，名册上的协调者）补的，同一时刻录的人的为准；改字按时刻换掉那一句，改空了的那句不显示。录的时候的字幕译文 `tr` 放进转写稿文件的 `tr`。文件的字节由转换一起交出（`Conversion.files`），主机导入时存下；本人的设备重签时转出的是同样的字节、同一个 CID。标题是 V0.2 录制列表上写的：这一场的标题。只录属于本城、搬过来的活动；那一场的主办还没升级，`event` 写替身的引用（`did:v02:<身份号>~v02-<编号>`），读的人照 `here` 换。录音素材隐藏、不公开、删掉的，整段录音都不搬。段的文件按 CID 写，`KEEP/files` 有它时带 `blob`。V0.3 放不下的剪掉、记在录音的 `v02.cut`：`cap`（实时字幕的钥匙） |
| `arc/comment` | `arc/comment` | 本人 | 指着的素材搬过去了、素材的作者升级了才搬 |
| `id/profile` + `site/card` | `site/card`（键 `card`） | 本人 | 名字、一句话介绍、链接块里最多 8 条链接；V0.2 名片的头像（自己的图按 CID 写、带 `blob`）、方向（`direction`）、全部格子（`blocks`：文字和链接）放在各自的字段里，花园再发布时照带 |
| `site/tree`（根地块现在显示的那一版：没被换掉的里最新的，撤下的不搬） | 花园：每页一条 `site/page`（键是页的编号，块照 V0.2，另有纯文字），再一条 `site/index`（键 `site`，`kind: "garden"`，页的顺序、主题、页里的图）；上传网页：一条 `site/index`（`kind: "static"`，文件按路径） | 本人 | 文件一律按 CID 写（V0.2 的 SHA-256 就是 CID 的摘要），版本里列的带 `blob`；主机从 `KEEP/sites/<身份号前 16 位>/` 把字节交给 blobs（报告的 `files.missing` 是那里没有的）。播客地块见下一行，别的地块不转。person-os 文档（`document`）不带，记 `document` |
| `site/tree` 的播客地块（`podcast`，现在显示的那一版） | `pod/show`（键 `podcast`：标题、介绍、主播、语言、分类、封面……）和每集一条 `pod/episode`（键 `v02-<guid>`，`show` 是节目的引用） | 本人 | 封面、音频按 CID 写、带 `blob`，字节同上取自 `KEEP/sites/`；单集的 `audio` 地址不写（要等城的 feed 服务给主机的地址），播放走文件 |
| `id/handle` | `garden/name`（键是名字，正文 `{}`） | 本人 | 照 V0.2 的顺序重放：先到先得，一人一个，空名字是放掉；V0.3 不收的名字（一个字、保留的）不搬。城的读法替还没升级的人占着这个名字，garden 主机认它（`packages/garden` 的 host.ts） |
| `polis/sola`（自动收入的授权） | `sola/auto`（键是组的编号） | 本人（开启或关掉的人），等他拿回策展人或协调者的职位才签（设备一面第 5 步） | 开着的（照 V0.2 的 `autoOf`：有钥匙、有起始日期）`key` 写 V0.3 城的 DID：V0.2 交给服务器的那把钥匙，现在由城的主机接手；起始日期、每周重复的收不收、标签、组的名字照旧。V0.2 服务器的地址 `host` 不带，记在 `v02.cut`。关掉的是 `{ on: false }` |
| `sola/follow` | `sola/follow`（键是组的编号） | 本人，等他拿回策展人或协调者的职位才签（设备一面第 5 步） | `on` 照 V0.2（没写 `false` 就是订着）；标签过 60 字的去掉，记 `tags` |
| `sola/rule` | `sola/rule`（键 `rule`） | 本人 | 发哪些、默认类型（V0.2 不认的照它算成 `auto`、`other`）；`venues`、`names` 两张表合成一张 `[{ place, id, name }]` |
| `sola/bind` | `sola/bind`（键 `bind`） | 本人（协调者） | 组的编号和名字、账号；`group` 空的是 `{ group: "", on: false }`；`via`（存凭证的那台 V0.2 服务器）不带，记在 `v02.cut`：城在 V0.3 的登录要协调者重新登录一次 |
| `sola/pick` | `sola/pick`（键是活动的新引用；`send`、`venue`、`kind`） | 本人（主办或能审的人） | 每人每场最新的一条（名册有 `sola` 时是 V0.2 算数的主办那边、城那边各一条）；活动的作者还没升级的先等 |
| `sola/skip` `{ ids }` | `sola/skip`（一个编号一条，键是那边的编号） | 本人 | 名册有 `sola` 时只搬 V0.2 算数的；另外城在导入时自己也签一份（主机一面第 7a 步） |
| `polis/account` | `sola/account`（键是那边的账号编号；`{ from, who, on }`） | 本人 | 对上的居民（`who`）换成他的 did:zu，还没升级的先等；解除的是 `{ who: "", on: false }` |

Social Layer 的这几种是设置（`src/convert-sola.ts`）：

- **哪一条算数照 V0.2。** 名册快照有 `sola` 时，只搬 V0.2 自己的代码在切换那天算数的那几条（签的那一刻能管、能审的人签的，每个键最新的一条；跳过是每一条），每条由签它的人重签；没有 `sola` 的旧快照，每个键取最新的一条，不管谁签的。搬不搬不看签的人现在在不在任。V0.3 读的时候，授权（`sola/auto`）和订阅（`sola/follow`）看签的那一刻签名人在不在任（zumind 0152），别的设置只认现在在任的人签的（`market/sola`、主机的 `sola-intake.ts`）。所以这两条由设备等本人拿回角色以后才签（设备一面第 5 步）：开启自动收入的人、订这个组的人升级、入城、拿回角色以后，自动收入自己接着跑，他以后卸任也照旧。
- **城的读法里没有它们。** 设置只认在任的人签的（授权和订阅看签的那一刻），城不在任，封存里的授权不能打开自动收入，所以第 6 步（城的读法）不读这几种（转换的 `reading`），没有 `v02-sola/*`。
- **后来的选择算数。** 设备重签时，这个路径上已经有本人签过的、或者任何人在 V0.3 里签的（正文里没有 `v02`），V0.2 的那条就不签，重跑多少次都一样：切换以后谁关掉了自动收入，开启的人后来再升级，也不会把它打开。授权和订阅例外的只有一处：本人以前从 V0.2 重签、签的时候还不在任的那条不算数，不挡住这一条（`convert-sola.ts` 的 `settled`）。

只封存、不转的：

| V0.2 | 为什么 |
|---|---|
| `tape/ask` | 补转写的请求：V0.3 没有位置 |
| `link/know`、`name/pet`（友人、备注名） | V0.2 是封给自己的，V0.3 的 `link/know` 是公开记录；公不公开要负责人定 |
| `live/*`（现场） | 化名签的不能重签到本人名下；V0.3 的 `live/say` 还没有化名 |
| `hack/*`（黑客松） | 分数是暂扣的；项目的形状不同 |
| `polis/` 的其余几种（邀请、驻留、友城、标志、门口……） | V0.3 没有对应的种类 |
| `ev/badge`、`ev/step`、`ev/ask` | V0.3 没有对应的种类 |
| `polis/invite` 等邀请 | 邀请里带的钥匙只有 V0.2 读得了（旧的邀请链接见 `apps/web`） |
| 问答、图文稿（`arc/block` 的 `qa`、`deck`） | V0.3 的档案馆没有现场提问和按录音翻页的图文稿的种类；图文稿的 PDF 在主机的 blobs 里（封存的 `files`） |
| `app/*`、`os/*`、`l10n/*`、`sleep/*`、`id/*` 的其余几种，`sola/ask`（不落盘的一次性请求） | 接口不通，或者 V0.3 没有对应的种类 |

## 迁到 did:webvh 的人

V0.2 里迁到 did:webvh 的人（钥匙环第 2 版），设备上只有签名钥匙 Kⱼ，没有开户那把 K₀，身份号推不出 Kⱼ。这把钥匙是不是他的，照 V0.2 自己的规矩判（server/state.py 的 `key_ok`、server/did.py、src/lib/didwebvh.js、src/lib/webvh.js；移植在 `src/webvh.ts`）：

- **证据**只用 V0.2 自己留下的：他签的 `id/did` 记录（带着整份日志和见证人的证明，迁移以后中继随他的每条记录一起发，所以公开标签上也有），和 V0.2 服务器存的 `KEEP/did/<SCID>.witness.json`、`.log.jsonl`。不因为文件在那里就信。
- **逐条验日志**，照 did:webvh v1.0 和 V0.2 的 `verifyLog`：SCID；每一条的 entryHash 接着上一条；每一条的 Data Integrity 证明（eddsa-jcs-2022）由这一条授权的更新钥匙签（开了预轮换的，钥匙的哈希要在上一条的 `nextKeyHashes` 里）；versionTime 递增、不在将来五分钟以外；写了见证人的条目要有够门限的见证人证明。哪一条不对就只算到它前一条。
- **是这个人的**（V0.2 的 `bound`）：第一条由开户那把钥匙签、更新钥匙只有它一把，DID 的路径是 `u/<身份号前 16 位>`。开户那把钥匙从身份号就核得出来（身份号是它的开户记录的指纹）。带着日志的 `id/did` 要由开户那把或日志里认过的钥匙签。
- **规范的那一份**（V0.2 的 `canonicalOf`）：开过预轮换的里面，开得最早的；同一个 DID 取版本多的。两份 SCID 不同、都开过预轮换的：V0.2 认先到的那份，落盘里看不出谁先到，这里不认（`did-log-forked`）。
- **认的钥匙**：规范那一份最后一版的 `assertionMethod`；停用了的一把都不认。换过钥匙的人，换掉的那把不再算（旧设备上的 `v02/from` 不认）；他换以前签的 V0.2 记录照样验得过、照样封存（V0.2 凭收据认它们，这里封存只验作者的签名）。

主机交出一个人待签的记录时（`/.well-known/pol-upgrade/v02/<旧身份号>`），连同这些记录的作者和提到的人的 `id/did` 一起给，设备用同一套函数自己验。

### 升级的回答

页面拿到的是代码，用自己的话说给人听：

| 代码 | 意思 | 本人能做什么 |
|---|---|---|
| `not-a-link` | 不是一条 `v02/from`，或者设备上还没签 | 重新升级 |
| `statement-unverified` | 旧钥匙签的那一句验不过 | 重新升级 |
| `statement-not-theirs` | 那一句不是这个旧身份签的 | 换一台存着这个身份的设备 |
| `statement-other-did` | 那一句指着别的 DID | 重新升级 |
| `no-did-log` | 钥匙不是开户那把，V0.2 的数据里也没有这个人的 did:webvh 日志 | 用存着恢复密钥（或第 1 版钥匙环）的设备升级 |
| `did-log-invalid` | 有日志，但没有一份验得过、是这个人的、开过预轮换 | 同上 |
| `did-log-forked` | V0.2 存着这个人两份不同的 DID 日志 | 找运营者 |
| `did-deactivated` | 这个人的 did:webvh 停用了 | 用存着恢复密钥的设备升级 |
| `key-not-current` | 这台设备的钥匙不在他的 did:webvh 现在认的钥匙里（比如换钥匙以前的旧设备） | 用现在那台设备升级 |

主机：`GET /.well-known/pol-upgrade/link/<旧身份号>` 回 `{ "state": "linked", "did", "key" }`（`key` 是成立的那条 `v02/from` 的签名钥匙）、`{ "state": "refused", "code", "why" }` 或 `{ "state": "none" }`；`GET /.well-known/pol-upgrade/person/<旧身份号>` 回城知道的这个人的情况（「先看再做」），里面的 `link` 是同一个回答。设备：服务 `upgrade` 的 `linkStatus(旧身份号)` 回同样的东西（连不上主机是 `undefined`），`carryOver` 的结果里有 `refused`。

一个旧身份已经连到别的钥匙的 DID 上时，设备不新建（`taken`）；真去送第二条连接，主机回 `deny`。

## 研究第十节的九问和 0134 的未决问题

1. **内容走路线 A 还是 B：A。** 封存是 V0.2 签名日志的原样，转换按应用来，只搬 V0.3 已经有种类的；理由：每类只转一次，不留一批旧样子的记录（0075）。
2. **旧的恢复密钥还算不算数：只算证明旧身份。** 新 did:zu 的轮换钥是新的，要本人另存；旧恢复密钥在别的设备上还能再证明一次旧身份、认领已有的 did:zu。理由：恢复怎么做（研究段 7 的 d）要和身份插件一起定，现在不把 V0.3 的控制权绑在 V0.2 的密钥串上。
3. **没来升级的居民：不算居民，但名单在。** 城不能替人签入城申请（specs/city.md「Residents」要本人的 join），`v02/roster` 列着他们，页面可以显示「还没升级的居民」。
4. **别人签给我的（签到、纪念章）：两样都要。** 封存里有城担保的原件；签发人升级后，他的设备把签到转成 `ev/seen` 重签。纪念章（Open Badges）V0.3 没有种类，只封存。理由：凭证只能由签发人重签（W3C VC 的做法）。
5. **私密和化名的：照研究 6.3。** 不公开的不进封存（封存是公开记录），只留在 V0.2 的落盘目录里；化名签的照旧封存在化名名下，从不重签。
6. **V0.2 工坊里的应用：不迁。** `app/*` 只封存；理由：按 V0.2 的接口写的，在 V0.3 里跑不了。
7. **健康应用：升级不管。** 健康的数据不在记录里（交给外面的后端、本机加密库），`health/*` 不进封存；理由：两套系统，切换时怎么办另定。
8. **封存留多久、放在哪：公开的部分在 V0.3 里永久留着**（城签的 `v02/record`，和别的记录一样跟着城走）；V0.2 的落盘目录由运营者只读保留，至少到 V0.3 有了非公开数据的设计（0029），因为不公开的那部分只在那里。
9. **主机一侧配对的那部分：是同一个包。** `@pol/upgrade/host` 和 `@pol/upgrade/device` 照 garden 的样子放在一个包里；理由：两面共用同一套读、验、转的纯函数，转换只写一份。
10. **0134：插件叫什么：`@pol/upgrade`，行的 id 是 `upgrade`。版本从 0.1.0 记**：pol 的 AGENTS.md 定了 2026-11-18 起每个包都从 0.1.0 开始，晚于 0134 的「0.0.0」。

研究第九节、第十一节里还有几件，答在这里：

- **名册快照**由 V0.2 自己的代码导出（研究九-6），这个包不重写 V0.2 的管城规矩，只核对快照的形状、每个身份号在封存里有开户（`check` 是 `inception` 或 `host`）。
- **旧短名**（`id/handle`）：城的读法替原主人占着（`garden/name` 一行），升级以后归城说接续他的那个 DID，他没入城以前也能签。V0.3 里有人先取了同一个名字的，归先取的人。
- **城的介绍、标志**：`pol/city` 只有名字，介绍、标志只封存。
- **第 3 版记录**（带见证人收据的）：只验作者那一份证明。同一条记录在几个标签上的几份，签名可能不一样，取原始字节最小的那一份，重跑选的也是它。
- **记录里的小数**：原始字节不动；转出来的正文只写整数（时间取整）。

## 名册快照

切换那天，在 V0.2 的库里用 V0.2 自己的 `src/lib/polis.js` 的 `cities(query)` 算出这座城，导出：

```json
{
  "type": "sibian-os/roster",
  "v": 1,
  "city": "<城号，64 位十六进制>",
  "at": 1790000000000,
  "members": [{ "id": "<身份号>", "roles": ["coordinator", "curator", "inviter"] }],
  "items": [{ "id": "<素材的编号>", "state": "open", "private": false }],
  "trashed": ["<删掉的活动的编号>"],
  "listed": ["<V0.2 日历上的活动的编号>"],
  "defaults": { "builtin": ["archive", "events"], "city": ["<城设的默认应用>"] },
  "sola": ["<V0.2 算数的 Social Layer 记录的编号>"]
}
```

`members` 是 `c.members`；`roles` 里 `coordinator` 是 `stewardsOf(c)`，`curator` 是 `c.curators`，`inviter` 是 `c.inviters`。`items` 是 V0.2 的 `src/lib/arc.js` 的 `archive(query)` 对每件素材的判定：`{ "id", "state": "open" | "hide" | "drop", "private": true | false }`。隐藏、删除算不算数要看签的那一刻谁能管这件素材（作者、它归属的城的协调者、活动的主办），这里不重写这套规矩，照 V0.2 自己算的。`trashed` 是 V0.2 的 `src/lib/ev.js` 的 `events(query, { trashed: true })` 里这座城被删掉的活动的编号（`polis/trash` 要签的那一刻能审才算，一样照 V0.2 自己算的）。`listed` 是 V0.2 的日历现在给来访的人看的这座城的活动：`events(query)` 里 `inCity(e, c)`、范围公开、没有取消的（V0.2 活动应用 `home.tsx` 的列法；删掉的、主办删除的 `events` 自己就不给）。`defaults` 的 `builtin` 是 V0.2 清单没写 `default: false` 的内置应用和服务（`src/apps/catalog.js` 的 `DEFAULTS`，读同一批清单），`city` 是 `polis.js` 的 `c.defaults`（旧 id 照清单的 `was` 换成现在的）。`sola` 是这座城的 Social Layer 记录里 V0.2 现在算数的那几条：协调者（签的那一刻能管）签的最新一条 `sola/bind`（`sola.js` 的 `bindOf`），能审的人签的最新一条 `sola/rule` 和每个组最新的 `sola/follow`（`ruleOf`、`followsOf`），每个组最新的 `polis/sola`（`solaauto.js` 的 `grants`），每一场主办那边和城那边各自最新的 `sola/pick`（`picksOf`），能审的人签的每一条 `sola/skip`（`skipsOf`），每个账号最新的 `polis/account`（`solahosts.ts` 的 `accountsOf` 的形状和 `reviewAt`）。没有 `listed` 的旧快照：城的读法里活动一律 `listed: false`，日志和报告（`as.listedKnown`）都写明；没有 `defaults` 的：不设默认应用（`defaultsKnown`）。

导出脚本是 `scripts/export-roster.mjs`，在一台有 sibian-os 检出和 V0.2 落盘目录副本的机器上跑：

```sh
node packages/upgrade/scripts/export-roster.mjs --v02 <sibian-os 检出> --keep <V0.2 落盘目录的副本> --out roster.json [--city <城号>]
```

它只读 `KEEP/*.jsonl`，记录都过一遍 V0.2 自己的 `kernel/facts-core.js`（签名、作者的钥匙、did:webvh 日志、收据，照因果序），再用 V0.2 的 `cities()`、`stewardsOf()`、`archive()`、`events()`、`inCity()` 和内置应用的清单算；落盘目录里只有一座城时不用写 `--city`。最后打一行 JSON：城名、记录数、V0.2 不收的条数、成员和各角色人数、素材按状态的件数、删掉的活动有几场、日历上有几场、默认应用、算数的 Social Layer 记录有几条（`sola`），给人核对。

上线以前，没有 V0.2 的落盘目录也能空跑一遍：`scripts/fetch-public.mjs` 照来访的页面那样读一座 V0.2 城的公开记录（只 GET：`/hub/_door`、`/hub/<标签>?since=&wait=0` 一页一页、每个发布了 did:webvh 的人的 `/u/<前 16 位>/did.jsonl` 和 `did-witness.json`；请求之间停一下，断线隔一会儿重问；只打条数和类型名，不打内容），摆成 V0.2 落盘目录的样子，导出名册和导入都照读：

```sh
node packages/upgrade/scripts/fetch-public.mjs --origin <V0.2 的网址> --out <新的空目录> [--pause <毫秒>]
```

它看不到的：V0.2 不给来访的人看的记录（不公开的、封给自己的、暂扣的），V0.2 存的文件，服务器的钥匙。怎么用见 `deploy/zuchiangmai.com/RUNBOOK.md`「上线前：用公开记录空跑一遍」。

## 主机的配置

默认不跑。`pol-host` 组合包里有一行 `upgrade`，是关着的；运营者在城的 patch 里打开并写配置：

```json
{ "op": "config", "id": "upgrade", "config": { "from": "/srv/v02/KEEP", "city": "<V0.2 城号>", "roster": "/srv/v02/roster.json", "keyFile": "<和 cities 一行同一个城的钥匙文件>", "keys": "<可空：V0.2 的 cities/<城号>.json>", "sola": "<可空：V0.2 的 sola/<城号>.cred.json>" } }
{ "op": "disabled", "id": "upgrade", "disabled": false }
```

正式机器（`deploy/zuchiangmai.com`）上这两条在 `layer.json` 里，值是 `V02_IMPORT_KEEP`、`V02_CITY`、`V02_ROSTER`，三个都空着时这一行关着；`keys`、`sola` 是 `V02_CITY_KEYS`、`V02_SOLA_CRED`，各自可空；`deploy.sh --import-dry-run` 先在数据副本上演一遍，上线当天怎么做见那里的 RUNBOOK「导入 V0.2 的数据」。`scripts/rehearse-release.sh` 用 `test/fixtures/v02-city` 演一遍这一行。

报告写在主机数据目录的 `upgrade/report.json`，也在 `/.well-known/pol-upgrade/report` 读得到：城的服务商钥匙和 Social Layer 登录带没带（`serviceKeys`、`solaLogin`，主机一面第 0 步，从不写钥匙）；每一遍签了几条、跳过几条、不公开的按原因各几条（`withheld`）、验不过的有哪些（`refused`）、名册有没有带 V0.2 对素材的判定（`itemVerdicts`）、不转给作者重签的素材按原因各几件（`leftOut`）和每一件（`left`）；城的读法（`as`：签了、本来就有、没收下、以前有这次没算出来的 `stale`，按它代表的类型的条数 `byType`（键是 `ev/event` 这样的类型），日历上的活动 `listed`，名册说没说 `listedKnown`，这一遍的毫秒 `ms`；0159 以前的 `v02/as` 搬了多少在 `old`：这一次删掉的 `removed`、以前就删了的 `gone`、其中这一遍没算出来、先原样签到新类型下的 `carried`、新类型下没收下或删除没收下所以还留着的 `failed`，0159 以后才导入的城四个都是 0）；默认应用（`defaults`，其中别人设过的 `defaultsSkipped`，pol 没有的 `defaultsNone`，名册说没说 `defaultsKnown`）；V0.2 城说过、V0.3 没处放的（`cityNotCarried`）；城替 V0.2 的审核人签的 Social Layer 跳过（`skips`：删掉的 `deleted`、跳过的 `skipped`、其中带系列的 `series`，签了、本来就有、没收下各几条，名册说没说 V0.2 算数的是哪几条 `known`）；每个人一行（`people`：名册上的角色 `roles`、接续他的 `did`、连不上的原因 `refused`、他的设备要签的 `convert`、等别人升级的 `waiting`，和其中等他拿回策展人或协调者职位的授权、订阅 `office`）。`people` 在有人连上、入城、拿回角色、签了授权或订阅时重算一遍，不等下次启动。`/.well-known/pol-upgrade/items` 交出名册里的 `items`、`trashed` 和 `sola`，设备转换时用。

## 断网时能不能用（0143）

- 主机一面不靠网络：读本机的目录、签城的记录、存进本机的库。只有签城的记录时要解析城的 DID，目录一时连不上（比如连接被断开）的那几条同一遍里隔一会儿再试几次，还不行就报「busy」，下次启动再跑。
- 设备一面：步骤表存在本机，断网时能开始、能看到停在哪一步。查重要问城，所以断网时不建身份（`wait`），联网后自己接着走；身份建好以后断网，名字（主机先到先得）和入城申请（治理记录）写 `offline`，联网后自己做，重签的记录照常签。读旧库、转、签都在本机，`ctx.store.write` 断网时留在队里。等职位的授权、订阅（设备一面第 5 步）断网时照设备上已有的城的治理记录判：还没拿回角色的留着，联网、入城、拿回角色以后签；已经拿回的照样签，联网后送出。建 did:zu 的那一步算 DID 不用联网，但创世操作要先交给目录，记录才送得出去（主机不认目录里没有的 DID）：现在外壳是联网时才建；断网时先签、联网后先交操作再送记录，要等身份插件（研究段 3.1）。

## 没做的

- ~~设备一面的界面入口和接线~~：已做（`apps/web/src/identity/`，@pol/web 0.6.7）。欢迎页先问本城有没有这个旧身份的 `v02/from`（同一把钥匙）：有就 `continueAs` 沿用；本城回答了没有才新建，创世操作先交给目录；连不上本城就不建，等联网。然后 `link`、`readOld` 加 `fromHost`、`carryOver`；每次打开再跑一次 `carryOver`。0.1.21 起找旧身份、判断去向和这几步的编排都在这个包里（步骤表）；0.1.22 起界面也在这个包里，外壳的延续页删了。
- ~~界面：步骤表自己的视图、旧版恢复密钥的输入框~~：已做（0.1.22，`src/client/`，见「界面」）。
- 城不是从 V0.2 升上来的时候（没有 V0.2 名册），这一行照样交出页面，登录页也有「我有旧版的恢复密钥」一项。设计里提过这种城什么都不登记，待负责人定；要做得先能在名册同步到本机以前知道这座城有没有 V0.2。
- 步骤表在「你的记录」这一步里不报中间进度（`carryOver` 一次签完），所以页面上的条数只在这一步结束时数上去。
- 手里只有旧版恢复密钥、而旧身份已经连到别的钥匙的 DID 上（在旧版里换过签名钥匙的人）：现在是 `taken`，引到新版的登录。要不要让他凭旧版恢复密钥认领那个新身份，待负责人定（设计第五节）。
- 两台设备同时升级同一个旧身份：后到的那条连接被主机拒收，结果是 `taken`，但它的 did:zu 已经建了、钥匙已经留在那台设备上（没有连接的空身份），要本人退出。先送连接、主机收下再留钥匙能免掉，要身份那一侧配合。
- 旧短名由城保留多久，待负责人定（设计第六节第 7 条）；现在一直留着。
- ~~设备一面的行进 `pol-device` 组合包~~：已做（@pol/bundle-device 0.2.7），`config` 空着，旧城号从城的 `v02/roster` 读（`v02CityOf`）。
- 断网时先建身份、联网后先交创世操作再送记录：外壳现在断网时不建（两台设备都断网各建一个，就成了两个人）。
- 接管 V0.2 的 Service Worker、保住旧地址（`/sites/…`、`/files/<哈希>`、`/u/<账号>/did.jsonl`、邀请链接）：在 `apps/web` 和主机，不在这个包。
- ~~第 2 版钥匙环签的 `id/successor` 只认「V0.2 服务器收下过这把钥匙签的记录」~~：已改成照 did:webvh 的日志逐条验（0.1.2，见「迁到 did:webvh 的人」）。
- did:webvh 的证据只看 V0.2 这一台的落盘。一个人的 DID 落在别的服务器上、又从没往这座城发过 Kⱼ 签的记录（所以这里没有他的 `id/did`）：`no-did-log`，要用存着恢复密钥的设备升级。
- V0.2 用见证人的收据认「换钥匙以前签的」记录；这里封存只验作者的签名，`check` 照旧写 `host`（V0.2 服务器收下时认过）。
- ~~一个人换过钥匙（Kⱼ，j ≥ 2），另一台设备还是第 1 版钥匙环（存着 S）：那台设备的 Zu 钥匙是 K₁，和新设备的 Kⱼ 不同，会建第二个 did:zu；城只认最早那条验得过的 `v02/from`。~~ 0.1.21 起不再建第二个：先升级的那台连上以后，另一台问到的是 `taken`；先升级的是存着 S 的那台时，连接由 K₀ 签、成立，后来的 Kⱼ 那台是 `taken`。
- ~~名册快照的导出脚本~~：已做（0.1.2，`scripts/export-roster.mjs`，用 V0.2 自己的代码）。
