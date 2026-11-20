# @pol/ui：把 V0.2 的一个应用搬过来

设备的 React 层（`ctx.ui`，zumind 0144）。界面照 DeepSeek Harness（dsh）画：它的插槽注册表、React 渲染器、状态存储。V0.2（sibian-os）的视图原样继承，底下的逻辑按 pol 的办法重写。

这份文档给搬应用的人看。读完它，再读 `market/bulletin/`、`packages/app-kit/src/views/bulletin.ts`、`packages/ui/src/views/bulletin/`：布告栏是搬好的样板。

## 一个应用分三处

| 放哪 | 是什么 | 语言 |
|---|---|---|
| `packages/app-kit/src/views/<应用>.ts` | 约定：应用交给视图的那一份 `api` 的类型。别处用 `@pol/app-kit/views/<应用>` 引入 | 严格 TypeScript |
| `market/<应用>/src/` | 逻辑：读写 Zu 记录，算出视图要的数据，`ctx.views.show("<视图名>", api)` | 严格 TypeScript，跑在隔间里 |
| `packages/ui/src/views/<应用>/` | 视图：V0.2 的那几个文件，加一个 `index.ts` | V0.2 原来的扩展名 |

三处都按文件夹自己收集，不用到别处登记。**只动自己应用的这三处**，外加 `packages/ui/test/views/<应用>.test.tsx`。

## 视图这一侧

1. 从 `/Users/kant/Zuzalu/sibian-os/.claude/worktrees/v02-ref/src/apps/<应用>/` 把视图文件和样式原样拷进 `packages/ui/src/views/<应用>/`。扩展名不改（`.jsx` 还是 `.jsx`），文案不改，类名不改，结构不改。
2. 改引入路径：`../../lib/X` 改成 `../../v02/lib/X`，`../../ui/X` 改成 `../../v02/ui/X`。`v02/` 里有 V0.2 的部件库（`v02/ui/`：按钮、弹纸、选择器、日期、时区……）和共用库（`v02/lib/`：`i18n.js`、`live.jsx`、`ui.js`、`frame.js`、`address.js`、`city-off.js`、`said.js`、`image.js`、`stamp.js`、`sigil.js`、`avatar.ts`、`art.js`、`perf.js`、`brands.js`、`perm.js`、`strip.js`、`fresh.js`、`inapp.js`、`json.js`、`outside.js`、`where.js`、`select.js`、`sign.js` 里不签名的那几样）。
3. 样式在视图模块里直接 `import "./<应用>.css"`。V0.2 的 `stylesheet(ctx, url)` 和 `later()` 不要了：按需加载由 `index.ts` 的 `load` 做。
4. 写 `index.ts`：

   ```ts
   import type { Views } from "../types.ts";

   export const views: Views = {
     // 应用自己的整页：不写 slot
     clock: { load: async () => (await import("./view.jsx")).ClockView },
     // 放进别的视图留的位置：写 slot（那个视图在 places 里声明的名字）和 order
     // "clock.badge": { slot: "hall.tiles", order: 20, load: async () => (await import("./badge.jsx")).Badge },
   };
   ```

   视图名全仓库唯一。整页的视图名就用应用名。视图要留位置给别的应用，就在自己那一项写 `places: ["<应用>.<位置>"]`，在组件里用 `renderSlot("<应用>.<位置>", {})` 画出来。
5. 视图组件拿到 `{ os, api, sub, renderSlot }`：`sub` 是地址里应用后面那一截；`api` 是应用交来的；`os` 见下。
6. V0.2 的应用专用库（只这个应用的视图用的 `src/lib/*.js`）拷进自己的文件夹（`packages/ui/src/views/<应用>/lib/`）。**不要改 `packages/ui/src/v02/`**，也不要往里加文件：缺什么写在交回的报告里。

### `os`：视图问壳要的

`packages/ui/src/os.ts` 的 `ViewOs`，成员名和答案照 V0.2 的 `OsHandle`：

`app`、`manifest`、`me()`、`name(did, fallback)`、`who(did)`、`seat(did)`、`title()`、`toast(text, bad)`、`go(path)`、`sheet(html, onMount, opts)`、`onBatch(patterns, fn)`、`versionOf(patterns)`、`city`（`now()`、`ready()`、`on(fn)`、`list()`、`get()`、`role(who)`、`can(what, who)`、`members()`、`count()`……）、`circle.on(fn)`。

- `os.go("events/abc")` 是 V0.2 的地址去掉开头的斜线：到装着的 events 应用的 `abc`；没装就去工坊。视图里的 `<a href="/events/abc">` 不用自己接：壳接住同站的链接，按同一条规则走。
- `os.sheet` 是 V0.2 的底部弹纸，用法不变。
- `os.city.now()` 是 V0.2 的 `CityView` 形状，由 pol 的 `ctx.city` 填；pol 还不知道的（简介、标志、待领签证、钥匙状态）是空的。

**`os` 上没有的**：`query`、`get`、`record`、`append`、`on`、`take`、`scratch`、`account`、`box`、`detach`、`present`、`meetKey`、`didOf`、`card`、`need`、`view`、`fill`、`offer`、`act`。视图里用到这些的地方，改成调 `api` 上的一个方法，那个方法在逻辑那一侧实现。

## V0.2 的 `index.js` 一分为二

V0.2 的 `index.js` 里混着两种东西：

- **记录的事**（`os.query`、`os.append`、`os.on`、`os.get`、`os.record`、算权限、折叠出列表）→ 进 `market/<应用>/src/`，经 `api` 露出来。
- **界面的事**（`os.sheet(html, onMount)` 画的纸、碰 DOM、选文件、开相机、`fetch` 第三方、`localStorage`、定时器、`navigator`、`performance`）→ 留在视图这一侧，拷进 `packages/ui/src/views/<应用>/`（比如 `flows.js`），拿 `os` 和 `api` 干活。纸里的 HTML、按钮、文案原样留着。

## 逻辑这一侧（隔间里）

- 隔间里没有 DOM，没有 `fetch`，没有定时器，`Date.now()`、`Math.random()` 不可用。时间用 `ctx.clock.now()`，随机用 `ctx.random.bytes()`。
- `api` 的形状照 V0.2 那个应用交给视图的那一份：**读的方法同步**，从内存里答（视图在渲染时直接调）；**做的方法异步**；一个 `watch(fn)` 或 `subscribe(fn)`，数据变了就叫，返回取消函数。
- 数据先全读进内存，`ctx.store.watch({}, reload)` 变了再读；一次只跑一趟读，中途又变了就读完再读一趟（见 `market/bulletin/src/board.ts`）。
- 记录用 `record(type, schema)`（`@pol/app-kit`）。已有的记录类型和形状不要改；V0.2 有而 pol 还没有的字段、类型，按 pol 现有的写法加，并在清单的 `grants` 里补上。
- 视图要 V0.2 的记录形状（`{ id, type, by, links, body, at }`）时，用 `@pol/app-kit/views/record` 的 `osRecord(type, item, links)`。
- V0.2 的 `os.scratch`（只在本机、不同步的草稿和设置）对应 `ctx.data`（`read(type)`、`write(type, key, value)`、`remove(type, key)`）：留在这台设备上，下次打开还在，不发给任何人。Zu 的值没有小数，带小数的整块存成 JSON 文本。
- 约定文件（`packages/app-kit/src/views/<应用>.ts`）只写普通的类型，不从 `@pol/device`、`@pol/zu` 引入：视图那一侧的类型检查读不了它们。
- 一条记录还没送到本城：`item.pending`。交给视图，视图用 `packages/ui/src/v02/unsent.tsx` 的 `<Unsent pending />` 标在那一条上。断网时写的东西先留在本机、联上再送，这是 pol 的本分，逻辑里不要因为断网就拒绝写。
- 原来的 `definePage` 数据页留着不动（没有 React 层的地方还用它），不再往里加东西。
- 用到的服务写在应用的 `inject` 里；清单（`package.json` 的 `pol`）不改 `name`。

### 文件

位元组经 `ctx.files`（在 `inject` 里写 `files`，清单的 `grants` 里写 `files: { write: ["image/*"] }`）：

- 逻辑里 `const kept = await ctx.files.put(bytes, type)`，立刻存进本机，不等网络；把 `kept.ref` 原样写进记录的内容，记录送到本城以后文件才跟着送。`ctx.files.state(cid)` 是 `pending`、`sent`、`refused`、`absent`。
- 视图把选好的文件读成 `Uint8Array` 交给 `api` 上的一个方法；缩图、读尺寸这类要 DOM 的事在视图这一侧做（`v02/lib/image.js`）。
- 视图显示一个文件：`packages/ui/src/v02/file.tsx` 的 `<FileImage os={os} cid={cid} type={type} />`，或 `useFile(os, cid, type)` 拿一个地址给 `<audio>`、`<a>`。底下是 `os.file(cid, type)`。

### 城的服务

AI、语音转写、链接卡片、地理、播客的订阅地址、Social Layer 是城的主机上的服务（`packages/host/SERVICES.md` 有每一种的调用和回答）。逻辑经 `ctx["svc.<名>"].call(调用名, 输入)` 调，回答是一个 map；谁在问由内核替本人签好，逻辑里不碰登录。

- 没有它整个应用就没意义的（助手离不开 `ai`），写进 `inject`：城没开这项服务，应用不启动，工坊在安装前就写「本城未加载…」。
- 只是其中一个按钮要它的（档案馆的「AI 整理」），写进 `optional`：`inject: { required: [...PAGE_SERVICES, "data"], optional: ["svc.ai"] }`，类型写 `AppContext<必需的, "svc.ai">`。每次用时读 `ctx["svc.ai"]`，是 `undefined` 就是本城现在没有：`api` 上给一个同步的 `canTidy()`，视图照 V0.2 画「本城尚未启用…」，不画按钮。不要把它存在变量里留着用，城开关服务时它会换。
- 失败时 `call` 抛出带 `word` 的错（同 `err`），`message` 是给人看的句子：`offline`（没联网）、`auth`（要先登录）、`none`（本城没有这一项）、`full`（今天的用量用完了）、`busy`（服务商忙或没配钥匙）等。应用自己留着失败的样子：把 `message` 交给视图显示，按钮还能再按。内核不替服务调用重试，断网时立刻失败。

```ts
export const inject = { required: [...PAGE_SERVICES, "data"], optional: ["svc.ai"] } as const;
type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

function tidyApi(ctx: Ctx) {
  return {
    canTidy: () => ctx["svc.ai"] !== undefined,
    async tidy(note: string): Promise<{ text?: string; failed?: string }> {
      const ai = ctx["svc.ai"];
      if (!ai) return { failed: "本城尚未启用 AI" };
      try {
        const { text } = await ai.call("chat", { messages: [{ role: "user", content: `整理成三条要点：${note}` }] });
        return { text: String(text) };
      } catch (err) {
        return { failed: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}
```

测试里给假的服务：`start(app, { services: { ai: async (call, input) => ({ text: "…" }) } })`；`device.calls` 是应用调过的每一次，`device.serve("ai", undefined)` 把服务拿走，假的服务里 `throw failure("full")` 演主机说不（`failure` 也从 `@pol/app-kit/testing` 来）。没给的服务：写在 `inject` 里的调用时抛 `none`，写在 `optional` 里的是 `undefined`。

### 现在还没有的

下面几样内核和主机还在做。用到的地方，**界面原样留着**，`api` 上的方法照约定写出来，实现里抛 `@pol/app-kit` 的 `notYet("files are not carried yet")`：括号里的话留给读代码的人，本人读到的是「暂不支持此操作」。并写进报告。不要造假数据，不要悄悄删掉入口。

- 人的资料卡（头像、简介）、认识的人（`os.circle` 的大部分）。
- V0.2 服务器上还没搬到城的服务里的几样：网页截图、按链接代取图片、AI 画纪念章。
- 应用之间的能力调用（`os.offer`、`os.act`）、化名（`os.alias`）、给自己看的盒子（`os.box`）。

## 文字

`t("中文原文")` 一个字都不要改，`domain("<应用>")` 的域名也不改：15 门语言包按「域 + 原文」查译文，改了就查不到。新加的句子可以直接写，没有译文时显示原文。

逻辑那一侧没有语言包：`api` 的方法抛错时写中文原文，`throw new Error("仅评委可评分")`；句子里有值的用 `@pol/app-kit` 的 `refusal("常用地点最多 {n} 个", { n })`。视图拿到的 `api` 是壳包过一层的（`src/said/`）：抛出来的话先按应用自己的域、再按 `os`、V0.2 服务器的回话、pol 自己的话（`pol-said`）查译文，视图照旧显示 `x.message`。不在 V0.2 语言包里的新句子要在 `src/v02/l10n/added.json` 里补英文。不要抛英文、记录种类、「pol has no …」给人看。

## 测试和检查

- 逻辑：`market/<应用>/test/*.test.ts`，用 `@pol/app-kit/testing`。
- 视图：`packages/ui/test/views/<应用>.test.tsx`，开头写 `// @vitest-environment happy-dom`；语言钉成原文，照 `packages/ui/test/ui.test.tsx` 的 `vi.hoisted` 那一行。直接画视图组件（从 `VIEWS.get("<视图名>")` 取，用 `react-dom/client`），`os` 用 `packages/ui/src/testing.ts` 的 `standInOs({ … })`，只给测试要看的那几样；不要引入 `UiService`、`@pol/device`。至少测：画得出来、主要的读法对、一个主要动作走到了 `api`。
- 交回之前在自己的工作树里跑，全过才算完：

  ```
  npx biome check --write market/<应用> packages/app-kit/src/views packages/ui/src/views/<应用> packages/ui/test/views
  npm run typecheck
  npx vitest run market/<应用> packages/ui packages/app-kit
  npm run build:market && npm run check:market
  ( cd apps/web && npx vite build )
  ```

- 继承来的代码（`packages/ui/src/v02/`、`packages/ui/src/views/*/`）有自己的规矩：`.js`、`.jsx` 不格式化、不检查类型；`.ts`、`.tsx` 用 `packages/ui/tsconfig.json`（严格，但没有 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`），从 `.js` 引入的东西当 `any`。约定和逻辑用仓库根的严格设置。

## 版本和提交

- 应用自己的版本只加最后一位（`market/<应用>/package.json`），`CHANGELOG.md` 加一条。
- 提交信息是英文的一句话，说清做了什么。不加署名行。只提交到自己的分支，不推送，不部署，不碰主检出。
- 要新的 npm 包：用 V0.2 `package.json` 里的同一个版本，精确版本装进 `@pol/ui`（`npm install -w @pol/ui --save-exact <包>@<版本>`），并写进报告。

## 交回的报告

写清四件事：做到了什么（哪些屏、哪些动作和 V0.2 一样）；哪些没做到、为什么；用到了哪些「现在还没有的」；动了自己三处以外的哪些文件（应该没有）。
