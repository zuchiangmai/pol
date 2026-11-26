# @pol/svc-social

这个包自己管版本（semver），和别的包无关。

## 0.1.4 — 2026-11-26

- 平台的应用密钥改由协调者配（zumind 0179）：X 的 `clientId`、`clientSecret`，Instagram 的 `appId`、`appSecret`，Farcaster 的 `apiKey`（Neynar），Bluesky 不要。存在主机的城钥匙里（`<records 根>/svc-keys/<城>.json`，权限 0600），一项一条，名字是 `<平台>.<名>`，照 svc-echo 的 `echo.<服务商>`；不进记录，不进回答。城配了的用城的，没配的用原来的环境变量（`X_CLIENT_ID` 等）。新调用 `keys`、`key` 只给协调者，拒绝写在调用里（ward，处理函数里再判一次）；改了记一条 `pol/keys`（键是平台）进城志。
- 改了马上生效，不用重启：适配器每次调用时才读密钥（`liveAdapterEnv`），`state` 的 `authKind` 按当时配的回。
- 记进城志的那条 `pol/keys` 签不成时只写进主机日志，不留下没人接的 Promise（密钥已经存好）。

## 0.1.3 — 2026-11-26

- 账号有了持有者：居民本人，或者城（zumind 0175）。一个持有者在一个平台可以连多个账号，凭据按账号存在 `social/<城>/<平台>/<持有者>/<账号>.json`；0.1.2 留下的 `<平台>/<人>.json` 第一次读到时挪进去。调用用 `account` 指明用哪个账号，城的账号再加 `owner: "city"`；只有一个账号时都可以不写，旧页面照常能用。
- 城的账号由协调者连接和断开；谁能用它发帖由新的配置项 `cityWho` 定，默认协调者。拒绝写在调用里，排期到点时再问一次。
- 排期任务记到账号上，到点只用这个账号；断开一个账号只清它自己的排期。任务记下每条帖子的 id 和链接、试过几次；`queue` 把这些连同排期的内容一起交回，设备据此补写回执。
- 连帖发到一半出错时不再整条报错：已经发出的几条作为结果交回（立即发布带 `error`，排期任务标 `partial`），主机不重发。
- 调度器失败后可以等一会再试，等多久由 `retryDelayMs` 定。

## 0.1.2 — 2026-11-25

- `xAdapter` 补齐 X API v2 原生分片媒体上传（`/2/media/upload/{initialize,append,finalize}` + `media.write` 权限）与 OAuth 2.0 `refresh_token` 过期自动换新；`insAdapter` 补齐容器 `status_code === "FINISHED"` 异步状态轮询与 60 天长期令牌自动续期；`bskyAdapter` 补齐 `refreshSession` 会话自动续期，并在服务调用与后台排期器中持久化更新后的凭据。

## 0.1.1 — 2026-11-25

- 支持 OAuth 授权携带受校验的站内 `returnTo` 回跳地址（从 `/post` 发起授权后直接回到 `/post`），并支持 Farcaster 创作者在绑定时填入个人 Neynar API 密钥。

## 0.1.0 — 2026-11-25

- 新增主机侧多平台社交服务插件 `@pol/svc-social`，提供 `bsky`、`farcaster`、`x`、`ins` 四项服务（按居民 DID 隔离凭据、OAuth 回调、配额守门、JPEG 媒体网关与后台定时排期执行器）。
