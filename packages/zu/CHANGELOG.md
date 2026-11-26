# @pol/zu

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.1.13 — 2026-11-26

- 跨设备登录信封 `keyMessage` / `readKeyMessage` 扩展可选首城同步锚点字段 `home?: string`（未提供时保持字节级向后兼容），供扫码授权新设备时一并携带账号的首座城邦主机 DID。

## 0.1.12 — 2026-11-25

- `waitForSealed` 轮询中继房间时显式携带 `cache: "no-store"` 并容忍单次网络请求抖动异常，避免瞬时断连把仍在有效期内的登录码误判为已过期。

## 0.1.11 — 2026-11-25

- 新增 `car.ts`：DASL CAR v1（`writeCarChunks`、`writeCar`、`readCar`、`encodeVarint`、`decodeVarint`），逐块核对 36 字节 DASL CID 的 SHA-256 哈希与 DRISL 规范编码，支持不分段合并的流式字节块输出（zumind 0043）。

## 0.1.10 — 2026-11-24

- 导出 `isValue` / `isValueMap` 类型守卫，`service()` 与 `descriptionProblem()` 改为显式校验收窄并移除 `as unknown` 强转。

## 0.1.9 — 2026-11-21

- `genesisOf(did, rotation, zuKey)`：用恢复密钥和设备的 Zu 钥匙重新算出造出这个 did:zu 的创世操作；算出的是别的 DID（别的钥匙，或者那条创世操作里还写了句柄、服务）就没有。操作的签名是确定性的，所以不用留着第一次的那一条。

## 0.1.8 — 2026-11-20

- 从服务的说明推出类型（照 AT Protocol 的 lex-cli 从 Lexicon 生成 TypeScript 类型的做法，这里不生成文件，直接从说明读）：`service({...})` 写一份说明，加载模块时就核对它是不是说明，并留下它的字面形状；`Args<说明, 调用名>`、`Ret<说明, 调用名>` 是一个调用的输入和输出，`CallName`、`ErrWord` 是调用名和它可能回的词；`ServiceClient<说明>` 的 `call` 每个调用一个重载，调用名、必填字段、字段类型、说明里没有的字段写错，类型检查就不过。整数是 `number | bigint`，和 `decode` 给回的一样。几份说明共用的一段写成 `as const satisfies CallShape`（或 `FieldShape`）。每次调用照旧按说明核对输入和输出：类型只管本地代码。

## 0.1.7 — 2026-11-20

- 修：`DidResolver` 把传进来的 `fetch` 当成自己的方法调用，浏览器自己的 `fetch` 这样调用会报「Illegal invocation」，查不了 DID。页面启动前按地址找别的城（apps/web shell/place.ts 经 findCity）因此总是找不到，退回本站的城。现在传进来的 `fetch` 当普通函数调用。

## 0.1.6 — 2026-11-20

- `Identity` 多了 `services`：DID 文档里的服务，按名字（文档的 `service` 列表、did:zu 最新一条操作的 `services`）；`cityHost` 读出城的主机（`pol` 服务、类型 `city`，zumind 0117、0157）。

## 0.1.5 — 2026-11-20

- `DidResolver.isCurrentKey`：目录里查不到的 DID（404、410）没有任何密钥，回 `false`，用它签的认证声明就不通过，主机回 401。以前这里抛 `ResolveError`，主机回 500「internal error」：预览站上一个浏览器留着目录里没有的身份，它每次带声明问 `zu-svc` 都得到 500。目录连不上时照旧抛错。

## 0.1.4 — 2026-11-20

- `officeTerms` 从城的治理链算出谁在什么时候担任什么职位（每一段从给他这个职位的那条记录的 `at` 起，到拿走它的那条为止），`heldAt` 判一个人在某一刻是不是担任某个职位：按一条记录签的那一刻判职位时用（zumind 0152）。

## 0.1.3 — 2026-11-19

- 城的状态可以一条一条地算：`CityFold` 按链的顺序每次用一条治理记录，用完就是到这一条为止的状态（规则 1 拿它判下一条）；`cityState` 改成用它从头走一遍，结果不变。`extendsChain` 判一条新记录是不是正好接在链尾，接得上就不用整条链重新排。`orderChain`、`cityState` 收的记录只要用到的几项（`ChainRecord`、`GovernanceStep`、`InvitationStep`），原来的 `GovernanceRecord`、`Invitation` 照样能传。

## 0.1.2 — 2026-11-19

- `encode` 拼接各段时按列表拼（新的 `concatAll`），不再把每一段当作一个实参展开：一页大记录（一段录音的转写有几千句）是几十万段，超过一次调用能带的实参个数，主机回这一页时栈溢出、答 500。编码出的字节不变。

## 0.1.1 — 2026-11-18

- 服务调用的失败回答不是 DRISL 时（主机前面的代理，或者出了故障的主机），词按状态码取：5xx 是 `busy`，别的照 `COMMON_ERRORS`。之前一律是 `deny`，把「等一下」说成了「拒绝」。

## 0.1.0 — 2026-11-18

- 第一个独立版本。Zu 协议核心：DRISL、CID、Ed25519、记录、城的治理链、sha256。
