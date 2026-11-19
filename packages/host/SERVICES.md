# 从应用里调城的服务

城的主机上有六种服务：`ai`、`stt`、`link`、`geo`、`feed`、`sola`。每一种的请求、回答、谁能调、配置字段，见 [ARCHITECTURE.md](../../ARCHITECTURE.md)「城的服务」；准确的形状写在各自的说明里（`src/plugins/<名>.ts` 的 `description`），主机在 `/.well-known/zu-svc` 按 CID 给出。

## 写法

应用的逻辑在 `inject` 里写要的服务，名字是 `svc.<服务名>`；调用是 `call(调用名, 输入)`，回答是一个 map：

```ts
export const inject = ["slots", "store", "svc.ai"];

async function tidy(ctx, note) {
  const { text } = await ctx["svc.ai"].call("chat", { messages: [{ role: "user", content: `把这段整理成三条要点：${note}` }] });
  return text;
}
```

| 服务 | 一行 |
|---|---|
| `ai` | `await ctx["svc.ai"].call("chat", { messages, json: true })` |
| `stt` | `const { job } = await ctx["svc.stt"].call("start", { ref: cid })`，之后 `await ctx["svc.stt"].call("get", { job })` 直到 `done` |
| `link` | `await ctx["svc.link"].call("card", { url })` |
| `geo` | `await ctx["svc.geo"].call("find", { q })` |
| `feed` | `await ctx["svc.feed"].call("url", { show: by + "~" + slug })` |
| `sola` | `await ctx["svc.sola"].call("pull", { group })` |

- 写在 `inject` 里的服务都是必需的：城没开这项服务，应用就不启动，并说缺哪一项。可有可无的不写进 `inject`，用到时再看城有没有。
- 时间是毫秒的整数。DRISL 没有小数。
- 文件不放进调用：先作为 blob 交给主机，再在输入里写它的 CID（`stt` 的 `ref`）。很短的录音可以直接放进 `audio`，不超过主机收的请求大小（默认 8 MiB）。
- `stt` 的活要一会儿：`start` 立刻回，`get` 每隔几秒问一次。

## 失败

调用失败时抛出带词的错误（`err`），按词决定下一步（ARCHITECTURE.md「设备和主机之间」）：

| 词 | 什么时候 |
|---|---|
| `bad` | 输入不对：缺字段、URL 不是 http(s)、查询太短 |
| `deny` | 调用的人不能做这件事，例如居民调 `sola/push` |
| `none` | 城没开这项服务 |
| `big` | 输入太大：消息太多、录音太大 |
| `full` | 今天（或这一分钟）的用量用完了 |
| `busy` | 服务商连不上、太忙、出错，或城没配钥匙；`text` 说是哪一种 |
| `gone`（stt） | 主机没有这份录音，或没有这件活 |
| `blocked`、`unreachable`（link） | 地址不在公网上；页面取不到 |
| `refused`（sola） | Social Layer 没收，`text` 是它的话 |

## 应用怎么调

隔间里的应用在 `inject` 里写服务的名字（`"svc.ai"`；可有可无的写进 `optional`），拿到的 `ctx["svc.ai"]` 只有 `call`。只给居民的服务，设备内核替本人给每一次调用签一份声明（specs/auth.md），应用看不到它，也不弹窗。写法和例子在 `packages/ui/README.md`「城的服务」。
