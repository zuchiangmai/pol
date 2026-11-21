# @pol/upgrade

这个包自己管版本，和别的包无关。

## 0.1.44 — 2026-11-21

- 界面插件自己登记 `/upgrade` 和 `/upgrade/key`（`ctx.layout.page`，键 `upgrade`，`/upgrade/key` 的 `sub` 是 `"key"`），标签页的名字照旧是「升级你的身份」「登录」。原来这两个地址由 React 层（`@pol/ui` 的 `pages/index.tsx`）替它登记，升级这一行卸了地址还在。现在地址跟着这一行：没起来或卸了，地址就是「找不到这一页」。地址的测试从 `apps/web` 搬到这个包的 `test/client/page.test.tsx`。

## 0.1.43 — 2026-11-21

- 「园地」改名为「花园」（负责人 2026-11-21：「园地应用，改名为：花园」）：界面上的字、说明和注释都改了。

## 0.1.42 — 2026-11-21

- 预备园地照 V0.2 的规矩判显示不显示：本人自己的根园地只算文件到齐了的版本。显示的那个替掉本人自己的根园地（城的读法里不再同时带本人旧的，旧版的文件也就不会被判「没有记录引用」而算失败）。
- 本人升级时，设备向主机要自己的预备园地（新地址 `/.well-known/pol-upgrade/prepared/<旧身份号>`），照同一个 `v02.id` 自己签，换掉城的读法；问不到主机时这一遍不签根园地。以前设备不知道预备园地：升级后签的是本人旧的园地，或什么都不签。
- 每个读得出的预备园地文件都原样存进主机数据目录的 `upgrade/prepared/`；报告的 `prepared` 多了 `ownFirst`、`kept`。读目录挪到 `src/prepared-folder.ts`，`src/prepared.ts` 设备也用。
- 签 `v02/from` 之前先问本城的主机跑的是哪座城（`pol-city`），不是这一座就不签，报错让人重开页面：签给别的城的关联送不到、也撤不回。

## 0.1.41 — 2026-11-21

- 导入读 V0.2 运营者替人预备的园地（配置 `prepared`）：V0.2 在 `/@<号>/` 显示过的，照本人的园地带过来，本人后来自己发了园地的不带（zumind 0169）。

## 0.1.40 — 2026-11-21

- 升级页画外壳的页和顶栏（`.v2page`、`.v2bar`）：引入 `@pol/ui-kit/page-bar.css`；样式表开头的说明指到新的地方。
- 升级页的按钮是设计的 `.btn`：页面引入 `@pol/ui-kit/kiln.css`。

## 0.1.38 — 2026-11-21

- `README.md` 里语言包的路径改成 `packages/ui/src/locale/l10n/`。只改文档。

## 0.1.37 — 2026-11-21

- 升级的引导成了自己的界面插件，照 DeepSeek Harness 的插件提供对象层服务的做法：这一行把 `guide` 提供成服务 `model.upgrade`（`guide.ts` 的 `GuideModel`、`guideModel`：快照是源 `guide`，加 `readKey`、`begin`、`setName`），`src/client/index.ts` 导出 `inject`、`apply`，把页登记进 `main`，键照旧是 `upgrade`（`GUIDE` 搬进 `guide.ts`，`device.ts` 照旧导出）。页拿钩子 `useGuide`、三个动作、标准的 `go(地址)` 和 `sub`；外面照旧包 V0.2 的盒子 `.ui-root.v02`，换语言整个重画。不再经 `ctx.views.show` 交给 React 层，不再拿 `os`，`use-guide.ts`（自己用 `useSyncExternalStore` 订阅）删掉，豁免表少两行。去的地址照旧（`/`、`/new/key`、`/receive`、`/receive/scan`、`/recover`、`/upgrade`、`/upgrade/key`），只是直接写外壳的地址，不再经旧地址换算。测试跟着改：`test/client/fake.ts` 的 `propsOf` 把假的引导做成登记给的那几样；组合测试等界面插件起来。

## 0.1.36 — 2026-11-21

- 旧城只转 V0.3 里有东西读的（zumind 0168）：治理和身份的旧记录、旧邀请、被删掉的活动、早期现场玩法、议程进度、自己签到、门口网站、旧应用包不再转，留在封存里。改名：`tape/translation`、`tape/speaker`、`tape/turn`、`arc/question`，现场的标记拆成 `live/hide`、`live/answer`。个人索引不带；`me/box` 的格子叫 `people`、`own`。

## 0.1.35 — 2026-11-21

- `POL_APPS` 去掉黑客松（`hack`）：负责人 2026-11-21 定黑客松不做了（zumind 0167），城的 V0.2 默认应用里有它的，升级时算「V0.3 没有这个应用」。读、转 V0.2 记录的部分和 `old-apps.ts` 的 `ADOPT` 不动。
- `POL_APPS` 也去掉助手（`aide`）。V0.2 的 `os/install`、`os/uninstall` 照旧读。
- `POL_APPS` 也去掉播客（`podcast`）。V0.2 的播客地块照旧转成 `pod/show`、`pod/episode`（主机的 `feed` 服务读它们）；测试核对转出来的正文用的形状从删掉的 `@pol-market/podcast` 搬进 `test/pod.ts`，开发依赖去掉它。`README.md` 不再说播客取 `v02-pod/*`。

## 0.1.34 — 2026-11-21

- `POL_APPS`（随 pol 来的 V0.2 应用）去掉睡眠：负责人 2026-11-21 定睡眠不做了（zumind 0167），城的 V0.2 默认应用里有它的，升级时算「V0.3 没有这个应用」，不再签它的 `app/default`。读、转 V0.2 记录的部分不动。
- `POL_APPS` 也去掉友人（zumind 0167）。

## 0.1.33 — 2026-11-21

- `README.md` 和 `device.ts` 的注释改指 P1b 以后的位置：身份这一侧由 `packages/client/ui-identity/src/wire.ts` 交出，`/upgrade`、`/upgrade/key` 由 React 层登记（`packages/ui/src/pages/index.tsx`），画的是 `main` 里键为 `upgrade` 的那一项。

## 0.1.32 — 2026-11-21

- 城的读法只带本城的治理过程：本城的建城记录和以本城为第一个链接的记录，别的 V0.2 城的不带（zumind 0166）。

## 0.1.31 — 2026-11-21

- 带钥匙的测试里 `ai`、`stt` 两行设 `probeMs: 0`，测试不去问真的服务商；行为不变。

## 0.1.30 — 2026-11-21

- 旧城每一种记录都有 V0.3 的格式（zumind 0166）：现场、专题、录制的逐句译文、说话人名字和翻页、图文稿、问答、议程进度、自己签到、邀请、城的设置、门口网站、应用发布都转成记录；被删掉的活动带过来不上日历、连同 `ev/trash`，不公开的活动写明 `scope`，被隐藏的图文稿连同 `arc/hide`；城的治理过程和身份的公开旧记录由城的读法原样带。本人升级时，设备用旧钥匙打开 `id/sealed`、`id/index`，连同只给本人看的其余记录封进 `me/box`；主机把本人的这两种密文交给本人的设备。

## 0.1.29 — 2026-11-20

- 城的服务商钥匙（V0.2 的 `cities/<城号>.json`：DeepSeek 给 `ai`，Soniox 给 `stt`，OpenRouter、justoneapi 照原名存着）和 Social Layer 登录（V0.2 的 `sola/<城号>.cred.json`）由配置的 `keys`、`sola` 两个字段各自打开，只在主机那边还没有时带过来，重跑不改；报告的 `serviceKeys`、`solaLogin` 写带没带，从不写钥匙。写了的文件不在、读不出，这一行加载时报错。

## 0.1.28 — 2026-11-20

- 旧短名不再因为一瞬间的先后被当成「被别人占了」：主机收下本人的 `v02/from` 时，升级那一半马上说已链接，管名字的那一半要等城稍后签的 `v02/link` 才认这个人；这中间签的旧短名会被拒（`deny`），名字一步原来就记成丢了，以后不再要，让人另取一个（预览站 2026-11-20 22:34 一位 V0.2 协调员就这样没拿回旧短名）。现在被拒后再问一次谁拿着这个名字：还是旧身份的替身、没人、或就是本人，就等城的话（`why: "link"`，照常轮询），下一轮再取；只有落在别的 DID 名下才算丢了。

## 0.1.27 — 2026-11-20

- 导入时城签的读法用记录本来的类型，正文是作者那条，`v02` 写明原作者和原键（zumind 0165）。已按 `v02-<类>/<种>` 或 `v02/as` 导入过的城，下一次运行自动改签成新类型，再删掉旧的。

## 0.1.26 — 2026-11-20

- 新身份在 PLC 目录注册的那一段看得见（负责人 2026-11-20）：步骤表 `identity` 一步把创世操作交给目录时，detail 带 `registering: true`，交完就去掉；页面重开时不沿用。「升级你的身份」卡片下面说「正在 PLC 注册…」，「正在迁移」的身份号一行转圈说「正在 PLC 注册」。

## 0.1.25 — 2026-11-20

- 迁移页换成新身份的头像（负责人 2026-11-20）：步骤表的 `identity` 一步带了 did:zu（新建的，或沿用的）之后，顶栏末尾本人的印纹从这个 did:zu 画，和之后桌面上画的是同一个；「正在迁移」「迁移完成」和要名字的那一屏都是。「升级你的身份」的卡片上，还没有 did:zu，仍是旧身份的印纹（`did:v02:<旧身份号>`）。印纹从卡片走到顶栏时落成新的那一个：旧的叠在上面淡出（`upg-was`，只在 `prefers-reduced-motion: no-preference` 里；要求少动效的人直接看到新的）。「这个身份已经升级」那一屏没有改。

## 0.1.24 — 2026-11-20

- 测试：起 `page` profile 的那份（`test/client/page.test.tsx`）模块表改用 `@pol/bundle-page/modules` 的 `pageModules`：`pol-page` 多了必需的 `ui-layout` 和 `ui-theme` 两行，`uiModules` 里没有它们。页面的地址归 `ctx.layout`，测试里照外壳那样登记 `/upgrade`（外壳自己的地址以前写死在 `UiService` 的 `POL_PAGES` 里）。代码没改。

## 0.1.23 — 2026-11-20

- 导入 V0.2 时，`dropped.jsonl`（V0.2 删掉的档案的指纹）不再当成标签文件读，不再报成读不出的行；它列的记录照「已删除」不带过来。同一行在几个标签里只验一次签，验签在主机上分片做，导入时主机照常应答（真实数据上 15.2 秒降到 5.8 秒，最长卡 54 毫秒）。

## 0.1.22 — 2026-11-20

- 升级的界面，这个包自己的 React 视图（`src/client/`，`@pol/upgrade/client` 导出 `UpgradeGuide`；zumind 0134、0160，整理/2026-11-20-升级插件-页面设计.html）。一页，地址 `/upgrade`，旧版恢复密钥在 `/upgrade/key`；没有桌面图标，工坊里不列。几屏：输入旧版的恢复密钥（密码框，`autocomplete="current-password"`，密码管理器会提出填旧版存的那一条）、升级你的身份（一个旧身份一张卡片：印纹、V0.2 里的名字、城的预检给的名字、身份、记录条数）、名字（城要本人给名字时）、正在迁移（一步一行，全做完同一页变成「迁移完成」）、这个身份已经升级（登录页的两种方式）。画哪一屏只看地址和快照，重开页面看到的就是停在哪。新建了 did:zu 时转到身份那一侧现有的恢复密钥三屏，存完回到这一页。
- `src/guide.ts`：交给界面的那一份，「源加动作」。快照是步骤表的快照加 `found`（钥匙库里的旧身份和旧版恢复密钥读出来的那一个，各带城的预检）；动作是 `readKey`、`begin(身份号)`、`setName`。打开页面不推步骤表（外壳启动时已经接着走了），只读钥匙库、问预检。钥匙不过界面：快照里没有钥匙，`begin` 只收身份号；读出来的旧版恢复密钥只在内存里。步骤表因为没有旧钥匙停住（`old-key`）时，读到同一个旧身份的密钥就自己接着走。
- 服务在做出步骤表时把这一份交给 React 层：`ctx.views.show("upgrade", guide)`，由这一行自己名为 `upgrade` 的小插件交（`GUIDE`），卸掉这一行页面就没有了。
- 品牌：Zuzalu 的原图（`src/client/zuzalu.png`，256 像素，sRGB，原样显示），在「升级你的身份」和「迁移完成」各出现一次；它的底色 `#0a7c66` 是 `--upg-brand`，只用在进度和「迁移完成」的对勾上。别的颜色、圆角、字体都是城的变量，页面、顶栏、按钮用登录页的类。
- 动效（只动 transform 和 opacity，弹簧缓动用 `linear()`、不支持时退回 `cubic-bezier`，全部写在 `prefers-reduced-motion: no-preference` 里）：各块依次进来，状态变了弹一下，本人的印纹从卡片走到顶栏，重签的条数数上去，填错的密钥轻轻晃一下。
- 测试：`test/client/guide.test.tsx`（每一屏、每一步的每种状态、断网、`taken`、旧钥匙要再给一次）、`words.test.tsx`（英文下页面上没有一个汉字）、`page.test.tsx`（经装载器起 `page` profile：这一行交出视图、断网时页面画得出且不建身份、卸掉这一行页面消失）、`test/guide.test.ts`（交给界面的那一份）。

## 0.1.21 — 2026-11-20

- 升级的对象层收进这个包（zumind 0134、整理/2026-11-20-升级插件-设计.md 第三、四、五节；只有对象层，界面下一次改）。
- 旧版恢复密钥入口（`src/oldKey.ts` 的 `parseOldKey`）：认 `sibian-key-1:` 加 base58 的那一串，空白不算，前缀可以不写，也认 person-os 的备份码（`PC` 开头 52 个字）。认得出就给出和第 1 版钥匙库一样的旧身份（`keysOf` 照收），认不出给原因：`empty`、`not-old-key`、`checksum`。种子只在内存里，不存、不进日志。
- 找旧身份和判断去向搬进来：`src/old.ts`（V0.2 的钥匙库）、`src/continuity.ts`（沿用 / 新建 / 等）原来在 `apps/web/src/identity/`，测试一起搬到 `test/continuity.test.ts`。旧钥匙和 did:zu 的纯函数（`keysOf`、`continueAs` 等）挪到 `src/identity.ts`，`@pol/upgrade/device` 照旧导出。
- 一个旧身份只对应一个 did:zu。设备：新建以前先问城（`find` 读 `pol-upgrade/link/<旧身份号>`），城已经把这个旧身份连到别的钥匙签的 DID 上，结果是 `taken`，什么都不建；城的话在先，这把钥匙以前签过的连接不再挡在前面。主机：一条连接成立以后，别的 DID 再送同一个旧身份号的 `v02/from`，交付时就拒收（`deny`，在 `records/check` 里判）；同一个 DID 重送照收。`link` 的回答多了 `key`（成立的那条 `v02/from` 是哪把钥匙签的）。
- 自动申请入城：连接被城认下以后，旧身份在名册上、本人还不是居民，设备以本人的钥匙签入城申请（`join`，`city/role`，和护照签的一样），不用去护照；本人自己离开过的、申请还在等的不再签。治理记录要主机当场回答，断网时不留，联网后自己签。这一行的授权多了 `city/role`。
- 旧短名：城的话为准（`preview` 的 `handle`）。城说了谁接续这个旧身份以后，设备自己取回（`takeName`，等主机回答）；被别人在新版里先取走的、原来没有短名的，这一步等本人给一个名字（`setName`）。`carryOver` 多一个选项 `names: false`，名字只由这一步签。
- 预检：`preview(旧身份号)` 和主机的 `GET /.well-known/pol-upgrade/person/<旧身份号>`：V0.2 里的名字、在不在名册上和角色、要重签几条（其中等别人的、等职位的各几条）、旧短名、连没连上和连到哪个 DID。访客也能问。
- 一张步骤表（`src/model.ts`，`@pol/upgrade/model`；`ctx.upgrade.model(...)` 给出）：源 `getSnapshot` / `subscribe`（两次变化之间是同一个对象）和动作 `begin(old)`、`setName(name)`、`resume()`（做不了抛中文句子）。快照里是旧身份的号和名字、结果（`new`、`same`、`taken`、`wait`）和按序的几步：`identity`、`name`、`standing`、`records`，有 Social Layer 授权的人多一步 `intake`；每步 `{ state, detail, at }`。表存在本机（`ctx.data`，类型 `upgrade/steps`，这一行的授权里有），重开页面接着走；每一步重做结果不变；断网的那一步写 `offline`，连上以后自己接着做，城准入、还职位的记录一到也自己接着做。表里没有任何钥匙。

## 0.1.20 — 2026-11-20

- 按本人的职务签授权和订阅之前，带 `{ force: true }` 读城：`ctx.city.refresh()` 现在不是每次都问主机，这一步要主机现在的状态。

## 0.1.19 — 2026-11-20

- 城的读法按它代表的记录种类分开类型（zumind 0159）：`ev/event` 的读法签成 `v02-ev/event`，键和正文不变。按 `v02/as` 导入过的城重跑时搬一次：新类型下收下了，再由城把旧的那条删除（主机丢掉旧正文），这一遍没算出来的旧条目先原样签到新类型下，再跑一次什么都不签；报告的 `as.old` 写这次删的、以前删的、原样搬的、还留着的各几条。

## 0.1.18 — 2026-11-20

- 播客搬过来：根以外的 `podcast` 地块转成 `pod/show`（键 `podcast`）和每集一条 `pod/episode`，封面和音频按 CID 写、带 `blob`，主机从 `KEEP/sites/` 交给 blobs。

## 0.1.17 — 2026-11-20

- 园地搬过来：每个人根地块现在显示的那一版（`site/tree`）转成 `site/page` 和 `site/index`（园地的页、上传网页的文件），文件按 CID 写、带 `blob`；主机从 `KEEP/sites/<身份号前 16 位>/` 把字节交给 blobs，报告多了 `files.missing`。撤下的不搬，播客地块不转。
- 名片整张搬：头像（自己的图按 CID 写）、方向、全部格子放在各自的字段里，不再记 `cut`。
- 短名搬：`id/handle` 照 V0.2 的顺序重放成 `garden/name`；`id/handle` 不再算只给自己的（V0.2 对谁都答一个人叫什么）。
- 设备上重签时，主机拒收的一条（比如还没入城时的名字）记进 `turnedDown`，其余照签，不再整个停下。
- 新脚本 `scripts/fetch-sites.mjs`：从 V0.2 网站取园地网站和名片的文件，填进 `KEEP/sites/`。

## 0.1.16 — 2026-11-20

- Social Layer 自动收入的授权（`sola/auto`）和它靠着的订阅（`sola/follow`）只认签的那一刻是策展人或协调者的人签的（zumind 0152），设备就等本人拿回职位再签：升级时先留着（`carryOver` 结果的 `forOffice`），看着 `ctx.city`，城照名册准入、恢复角色的治理记录一到就当场签，签的时刻不早于职位开始的那一刻；页面没开着的，下次打开时签；断网时照设备上已有的城的记录判，还没拿回角色的一样留着。以前在本人还没拿回角色时签过的，不算，不当已经签过，拿回角色时再签一次。协调者升级、入城、拿回角色以后，自动收入自己接着跑，不用谁去策展里重新打开。拿不回职位的，这两条一直不签，主机报告里每个人一行多了 `office`（等职位的条数）；`people` 在有人连上、入城、拿回角色、签了授权或订阅时重算，不等下次启动。别的种类照旧：`ev/review` 等现在的读法按现在的职位判，什么时候重签不影响算不算。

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
