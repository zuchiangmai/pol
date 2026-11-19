# @pol/ui

这个包自己管版本（semver），和别的包无关。

## 0.1.13 — 2026-11-19

- 人名照这个次序取：本人的名片（`site/card`）→ 城从他的旧版身份留下的名片 → 园地的名字 → 短的写法；名片、旧版记录、`v02/from`、园地名字一有变化就重新取（以前没取到的永远不再问）。
- 旧版留下的活动、素材、告示、策展里的活动标「旧版」（沿用各自的小标记样式，悬停说明是本城从旧版保留下来的）；活动页报名那一块换成一句「这场活动来自旧版，主办还没有升级，暂时不能在这里报名或管理。」，从别处收进来的给「去来源页面」；素材页写明不能修改、隐藏或删除；策展里没有审核、删除、改主办；布告栏的旧告示没有撤回。

## 0.1.12 — 2026-11-19

- 内置的英文语言包加了升级页的四句。

## 0.1.11 — 2026-11-19

- `@pol/ui/words` 的 `appTitle(应用, 名字)`：装着的应用的名字按这个人的语言说（V0.2 的语言包里有各应用的名字）；视图里的 `os.title()` 也用它。

## 0.1.9 — 2026-11-19

- 新出口 `./words`（`src/words.ts`）：外壳和随 pol 来的插件按域取 `t`、`fmt`，`onWords` 在字变了（语言包到了、换了语言）时通知，`applyLanguages` 换语言不刷新页面。和视图用的是同一份 `v02/lib/i18n.js`，整页一个语言状态。
- `v02/lib/i18n.js` 加 `applyPrefs`（标了 `pol：`）：记下选择，重算回退链，再载语言包、挑译文；`v02/l10n/pick.js` 的 `chooseLang` 改用它，「设置 → 语言」换语言不再刷新页面，载不上语言包才刷新。加 `i18n.d.ts` 给严格的代码用。
- 英文语言包（`packs/en.json`）加上外壳和插件新写的句子（域 `pol-shell`、`pol-identity`、`pol-passport`、`pol-push`、`pol-services`、`pol-hall`），作者自己翻的。

- 居民的公开页（`/@名字`）：根多了一个位置 `shell.person`，哪个应用交了读者视图（园地的 `garden.read`）就由它画；`ctx.ui.person(sub, place)` 给外壳那一个盒子，`hasPerson()` 说有没有应用画。

## 0.1.8 — 2026-11-19

- 导出 `./v02/ui`（`src/v02/lib/ui.js`）：外壳的「连接新设备」用它的二维码（`qr`）和取景框（`lens`）。

## 0.1.7 — 2026-11-19

- 视图 `log`（V0.2 的日志）和 `hall`（V0.2 市政厅的语言、数据两块），给随 pol 来的插件 `app-log`、`app-hall` 用。

## 0.1.6 — 2026-11-19

- `os.waiting(n, label?)` 和 `os.unread(on)`（V0.2 的）：视图说这个应用有几件等着本人处理、有没有没看过的；按应用名记在 `ui.signals()`，`ui.onSignals` 通知外壳，桌面画成图标上的红色数字和小点。应用卸下就清掉。`standInOs` 也有这两样。
- `@pol/ui/fresh`：V0.2 的 `fresh.js`（有新版时挑不打断人的时候重新载入），外壳从这里取，和视图的 `hold` 是同一份。

## 0.1.5 — 2026-11-19

- `README.md`：「城的服务」一节，逻辑怎样调城的服务、怎样先看本城有没有、失败怎样交给视图。「现在还没有的」只剩还没搬的几样。

## 0.1.4 — 2026-11-19

- 健康：V0.2 的整个应用和它的库（`src/views/health/`）。数据库还在 V0.2 放的地方（OPFS 里加密的 SQLite），不搬、不重新加密；在这个地址用过 V0.2 的人，数据还在。用到的包和 V0.2 同版本：@aztec/sqlite3mc-wasm 5.3.0、onnxruntime-web 1.31.1、@huggingface/tokenizers 0.2.0、fflate 0.8.3。

## 0.1.3 — 2026-11-19

- 随 pol 来的视图现在有：布告栏、水钟、播客、广场、友人、睡眠、录制、回声、策展、现场、Social Layer、黑客松、活动、大使馆、档案馆、园地、助手、在地传输、健康服务台。都是 V0.2 的界面，逻辑在各应用的隔间里。
- 黑客松读演示文稿用的 pdfjs-dist 6.4.299、pptxtojson 2.2.0，健康服务台加密用的 @noble/curves 2.4.0，和 V0.2 同版本。

## 0.1.2 — 2026-11-19

- `os.file(cid, type)`：视图按 CID 显示一个文件（`ctx.files` 的 `show`）；`src/v02/file.tsx` 有 `<FileImage>` 和 `useFile`。
- 视图里同站的链接由壳接住：V0.2 的地址（`/events/…`、`/friends/…`）到装着的同名应用，`oldPath` 也按这条规则。
- `src/testing.ts`：给视图测试用的替身 `os`（`standInOs`）。
- 水钟算接口流量时把主机的 `/.well-known/` 算进去。

## 0.1.1 — 2026-11-19

- V0.2 的部件库（`src/v02/ui/`：按钮、弹纸、确认框、选择器、组合框、日期、钟点、时区、标签输入、菜单、开关、头像）和共用库（`src/v02/lib/`）整批搬来，V0.2 的视图改两处引入路径就能接上。用到的包和 V0.2 同版本：radix-ui 1.6.7、lucide-react 1.50.0、react-day-picker 9.14.0、cmdk 1.1.1、@dicebear/core 10.7.0、zod 4.6.7。
- V0.2 的底样式（`src/style.css`）全部搬来，按规则收进 `.v02` 里（`src/v02/style.css`）：每条规则前面加 `:where(.v02)`，不加分量，视图自己的规则照样赢。浮层（Radix 的 Portal）挂进 body 上带 `.v02` 的盒子，底样式在浮层里也管用。
- 多语言：V0.2 的 `i18n.js` 和 15 门语言包。按这个人的语言只载用得到的那几门，载到了当前的视图重画一遍。语言包的版本跟着这个包的版本走。
- `os`（`src/os.ts`）补全成 V0.2 视图用到的那一部分：`me`、`name`（这个人在本城的空间名）、`who`、`seat`、`title`、`toast`、`go`（V0.2 的地址）、`sheet`（V0.2 的底部弹纸）、`onBatch`、`versionOf`、`city`（V0.2 的 `CityView` 形状，由 `ctx.city` 填）、`circle.on`。
- 视图按文件夹自己收集（`src/views/<应用>/index.ts`），代码在应用交出视图时才取。一个应用可以交几个视图：自己的整页，和放进别的视图留的位置里的。
- 继承来的代码有自己的类型检查设置（`tsconfig.json`）；`README.md` 写了怎么把 V0.2 的一个应用搬过来。

## 0.1.0 — 2026-11-19

- 新建：设备的 React 层，`ctx.ui`。照 DeepSeek Harness 的做法（zumind 0144）：用它的插槽注册表（`@deepseek-ai/dsh-client-ui-slots`）、React 渲染器（`dsh-client-ui-renderer`）和状态存储（`dsh-client-store`），版本钉在 0.1.7-rc.1，和 V0.2 线上的一样。它们要的 Cordis 给的是 pol 自己收的那一份。
- dsh 的插槽注册表也叫 `slots`，和 pol 现有的重名，所以它活在自己的上下文里（`ctx.isolate("slots")`）；pol 原来的插槽不动。
- 根登记两个子插槽：`city.app`（按应用分派）和 `city.overlay`（叠在上面的一列，现在只有提示条）。
- 第一个视图：布告栏，V0.2 的 `view.jsx` 原样搬来（改成了 TSX），连同它的样式。V0.2 的视图要的几样（`useTick`、`fmt`、返回键、底样式）在 `src/v02/`。
- pol 加的只有一处：还没送到本城的告示，在那张纸上写「未送出」或「送出中」。
