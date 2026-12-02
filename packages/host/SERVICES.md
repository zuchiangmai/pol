# 从应用里调城的服务

城的主机上有内置服务：`ai`、`stt`、`art`、`link`、`shot`、`geo`、`sola`、`echo`，社交发布服务（`@pol/svc-social`：`bsky`、`farcaster`、`x`、`ins`、`fb`），以及开关服务 `switch`（`@pol/svc-switch`），以 `packages/contract/src/svc/` 为准。每一种的请求、回答、谁能调、配置字段，见 [ARCHITECTURE.md](../../ARCHITECTURE.md)（Kernel and default plugins）；准确的形状写在各自的说明里（`packages/contract/src/svc/<名>.ts` 的 `description`），主机在 `/.well-known/zu-svc` 按 CID 给出。

## 写法

应用的逻辑在 `inject` 里写要的服务，名字是 `svc.<服务名>`；调用是 `call(调用名, 输入)`，回答是一个 map：

```ts
export const inject = ["views", "store", "svc.ai"];

async function tidy(ctx, note) {
  const { text } = await ctx["svc.ai"].call("chat", { messages: [{ role: "user", content: `把这段整理成三条要点：${note}` }] });
  return text;
}
```

| 服务 | 一行 |
|---|---|
| `ai` | `await ctx["svc.ai"].call("chat", { messages, json: true })` |
| `stt` | `const { job } = await ctx["svc.stt"].call("start", { ref: cid })`，之后 `await ctx["svc.stt"].call("get", { job })` 直到 `done` |
| `art` | `const { job } = await ctx["svc.art"].call("start", { prompt, n: 4 })`，之后 `get { job }` 直到 `done`，每张图按 `ref` 用 `ctx.files.read(ref)` 取 |
| `link` | `await ctx["svc.link"].call("card", { url })` |
| `live` | `key` / `issue`（居民盲签领本场 POPRF 通行证）→ 无登录态 `say` / `like`（由城 DID 匿名代签） |
| `shot` | `const { job } = await ctx["svc.shot"].call("start", { url })`，之后 `await ctx["svc.shot"].call("get", { job })` 直到 `done`；图的 CID 是 `ref` |
| `geo` | `await ctx["svc.geo"].call("find", { q })` |
| `sola` | `await ctx["svc.sola"].call("pull", { group })` |
| `bsky` / `farcaster` / `x` / `ins` / `fb` | `await ctx["svc.x"].call("publish", { posts })`（见 `packages/contract/src/svc/social.ts`）；平台的应用密钥（X 的 Client ID 与 Client Secret、Instagram 和 Facebook 的应用 ID 与密钥、Farcaster 的 Neynar 密钥）由协调者在大使馆配：`keys` 看哪几项已配、`key { name, key }` 配一项（空的回到主机环境变量里的那一把），只回状态，不回密钥，存在主机的城钥匙里（zumind 0179） |
| `echo` | `await ctx["svc.echo"].call("inspect", { url })`；协调者发起多渠道检索 `start`、查 `job`、配钥匙 `key` 与额度 `caps` |
| `switch` | `await ctx["svc.switch"].call("set", { id: "social", on: true })`；只给协调者：`list` 看运营者交给城开关的行和各自开没开，`set` 开关一行（见下「城开关主机服务」） |

## 类型

内置服务的 `ctx["svc.<名>"]` 都带着各自说明的类型（`@pol/contract/app` 导出、由 `@pol/app-kit` 转发的 `CityServices`）：调用名、必填字段、字段类型写错，或者写了说明里没有的字段，`npm run typecheck` 就不过；回答也有类型，不用 `as`。做法照 AT Protocol 的 lex-cli（从 Lexicon 生成 TypeScript 类型），只是不生成文件：类型直接从说明读。

```ts
import type { CallInput, CallOutput } from "@pol/app-kit";

const got = await ctx["svc.geo"].call("find", { q }); // got.items: { label: string; place: string }[]
type Chat = CallInput<"svc.ai", "chat">;               // 一个调用的输入，要单独写类型时用
```

- 整数是 `number | bigint`：DRISL 里超过 2^53 的整数解出来是 bigint。时间、计数都在 number 的范围里，要算时先 `Number(x)`。
- 只要 ai、stt 都有的 `state`、`key` 两个调用时，用 `KeyedService`（大使馆这样问两种服务的钥匙）。
- 两头都按说明核对：主机收到调用时核对输入、交出回答前核对输出；设备的服务表（`checkedCall`）在发出前核对输入（不合的回 `bad`，不发请求），收到回答后核对输出（不合的回 `broken`：是来源错了）。所以不管服务来自城还是本人选的别的来源，到应用手里的回答都合它声明的说明，应用不用再自己查必填字段。来源没给说明、或调的是说明里没有的调用时，原样转交。

**加一种服务**：说明写成 `export const description = service({ ... })`（`@pol/zu`），加载模块时就核对它是不是说明；provider 写成 `provider(description, { 调用名: async (input, ctx) => 输出 }, allows)`（`src/svc.ts`），少一个调用、多一个说明里没有的调用、回答不合 `ret`，类型检查都不过。几份说明共用的一段（如 `svc-kit.ts` 的 `STATE_CALL`）写成 `as const satisfies CallShape`，不然字面形状会丢。给应用用的，在 `packages/contract/src/app.ts` 的 `CityServices` 和 `AppServices` 各加一行。

## 规矩

- 写在 `inject` 里的服务都是必需的：城没开这项服务，应用就不启动，并说缺哪一项。可有可无的不写进 `inject`，用到时再看城有没有。
- 时间是毫秒的整数。DRISL 没有小数。
- 文件不放进调用：先作为 blob 交给主机，再在输入里写它的 CID（`stt` 的 `ref`）。很短的录音可以直接放进 `audio`，不超过主机收的请求大小（默认 8 MiB）。
- `stt` 的活要一会儿：`start` 立刻回，`get` 每隔几秒问一次。`shot` 也一样，一张图通常两三秒，最长 `timeoutMs`（默认 30 秒）。
- `shot` 的图是主机已经存着的 blob：记录里直接写它的引用（`ref`、`mime`、`size`），设备不用再上传；没有记录引用的图过一天丢掉。

## 用量与状态记在盘上

- 每项服务的额度（一个人一天、全城一天，有的还按分钟）用了多少，主机记在数据目录的 `svc-usage/<城>/<服务>.sqlite`（`@pol/svc-kit` 的 `usage.ts`），每用一次写一行。主机重启后，这一天（这一分钟）已经用掉的照算，不会重新给满；到了下一天（下一分钟）从零算，上一段的计数删掉。
- 记在盘上的：`ai`、`art`、`stt` 的每天；`shot` 的每分钟和每天；社交发布四个平台各自的每天；`echo` 的 `inspect` 每分钟。`echo` 每月的检索次数本来就记在它的状态文件 `echo/<城>.json` 里。
- `geo`、`link` 只有每分钟的计数，仍只在内存，重启归零。
- 社交发布的排期（`social/<城>/queue.json`）和 `echo` 的状态整份写入：先写到旁边的文件、刷到盘上再换名，上一份留作 `.bak`（`state-file.ts`）。读不了的文件挪到 `.bad-<时间>`、改读备份；备份也读不了，就答 `busy`，不往那个文件上写，等运营者处理。

## Social Layer 的自动收入

`sola` 这一行配了 `auto: true` 时，主机替城跑 V0.2 的自动收入（`src/plugins/sola-intake.ts`）：

- **谁交给它**：能审的人（协调者、策展人）在「收入」页给订着的组打开自动收入，签一条 `sola/auto`（键是组的编号，`key` 写本城的 DID）。授权和订阅按签的那一刻判（zumind 0152）：签的时候签名人是协调者或策展人，才算数，之后卸任照样算；签的时候不是的，以后被任命也不算。算数的最新一条开着、`key` 是本城、本城还订着这个组（算数的最新一条 `sola/follow` 开着），才收。
- **每一轮**（`pullMs`，默认 10 分钟；开机时、有人改了授权或订阅时马上一轮）：读这个组接下来的活动（起始日期在今天以前的，再加那一段），只要授权里选的标签；没收过（删了的也算收过）、没跳过（`sola/skip`，在任的人签的或城自己签的：升级导入时城替 V0.2 的审核人删掉、跳过的那几场各签一条）、不是本城发出去的（`sola/sent`；V0.2 发出去的，那边的回链指着城保管的一条 V0.2 记录）、不在删到以后的系列里（`ev/trash` 带 `series`，或城签的 `sola/skip` 带 `series`）、那边没取消、按它自己的时区落在起始日期或以后、不收每周重复时不在系列里的，按时间先后，一轮最多 `maxNew` 场（默认 60），以城的钥匙签 `ev/event`（键 `sola-<那边的编号>`）。收进来的每一场，那边的标题、时间、地点、时区、计划人数、封面、主办改了，这边还不一样的跟着改；那边取消、恢复了跟着取消、恢复；这边改过、那边没再改的那一项不动。
- **不用钥匙**：读的是 Social Layer 的公开接口，不要城的登录，也不要服务商的钥匙。
- **记**：每轮的结果城签进 `sola/host`（键 `host`）：`auto { key: 城的 DID, at, ok, said?, next? }`，失败时 `said` 是那边的原话。结果没变时一小时签一次。看到的那边的样子存在数据目录 `sola/<城>.intake.json`，只有主机能读。
- **停**：授权关了（能审的人签了一条更新的关掉，或者开启的人撤回）、不再订这个组，就不再签；收进来的那几场也不再进日历，直到又有一条授权。开启的人卸任不停。这一行关着时不跑；测试里不配 `auto` 就不跑。

## 城开关主机服务

每项主机服务是装载器里的一行，开不开由机器的层定。运营者在 `switch` 这一行的 `offer` 里写明交给城开关的行和各自的默认（zumind 0182）：

```json
{ "op": "config", "id": "switch", "config": { "offer": { "ai": true, "link": true, "social": false } } }
```

- `offer` 写了主机上没有的行、主机必需的行（`http`、`records` 等）或 `switch` 自己，这一行加载时就报错，什么都不开关。没写进 `offer` 的行照层的设置，`set` 回 `fixed`。
- 协调者 `set { id, on }`：城签一条 `pol/svc`（键是行 id，内容 `{ on, by }`），主机不重启就照它开关那一行，答回各行现在的样子。开机时、这种记录到来时都照最新一条；没有记录用 `offer` 里的默认，所以重启后还是协调者选的。
- 打开一行先试再签：主机先把这一行打开，这一行在这台机器上起不来（`shot` 没有浏览器、浏览器起不来，或这一行的配置错了），就当场关回去，`set` 回 `unready`，`text` 是这一行自己说的原因，城不签记录，大使馆告诉协调者要由服务器运营者处理。开机时、记录到来时照记录打开的一行起不来，也关回去，不留下「开着却没有服务」的一行。
- 关掉一行只卸下它的插件：密钥、凭据、排期都留在磁盘上。`social` 再打开时，关着时到点的排期标为失败（`MISSED_WHILE_OFF`），不晚发；到点不超过 `lateMs`（默认 2 分钟）的照发，算重启。
- 设备收到城的 `pol/svc` 就重读 `zu-svc`，打开的服务不刷新页面就出现。`deploy/zuchiangmai.com` 用 `render-layer.ts --data` 渲染的副本不交出任何行（`offer` 为空），照层的设置跑，不会因为复制来的记录开出第二个发帖的 `social`。

## 失败

调用失败时抛出带词的错误（`err`），按词决定下一步（ARCHITECTURE.md（Device and host sync））：

| 词 | 什么时候 |
|---|---|
| `bad` | 输入不对：缺字段、URL 不是 http(s)、查询太短 |
| `deny` | 调用的人不能做这件事，例如居民调 `sola/push` |
| `none` | 城没开这项服务 |
| `big` | 输入太大：消息太多、录音太大 |
| `full` | 今天（或这一分钟）的用量用完了；主机重启不会重新给满（见上「用量与状态记在盘上」） |
| `busy` | 服务商连不上、太忙、出错，或城没配钥匙；`text` 说是哪一种 |
| `gone`（stt） | 主机没有这份录音，或没有这件活 |
| `blocked`、`unreachable`（link、`shot/start`） | 地址不在公网上（或端口不是 80、443）；页面取不到、域名解析不了 |
| `refused`（sola） | Social Layer 没收，`text` 是它的话 |
| `fixed`（switch） | 这一行运营者没交给城开关，照机器的层 |

## 应用怎么调

隔间里的应用在 `inject` 里写服务的名字（`"svc.ai"`；可有可无的写进 `optional`），拿到的 `ctx["svc.ai"]` 只有 `call`。只给居民的服务，设备内核替本人给每一次调用签一份声明（specs/auth.md），应用看不到它，也不弹窗。应用写法和例子在 [packages/ui/README.md](../ui/README.md)。
