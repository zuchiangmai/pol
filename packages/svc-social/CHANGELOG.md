# @pol/svc-social

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-25

- `xAdapter` 补齐 X API v2 原生分片媒体上传（`/2/media/upload/{initialize,append,finalize}` + `media.write` 权限）与 OAuth 2.0 `refresh_token` 过期自动换新；`insAdapter` 补齐容器 `status_code === "FINISHED"` 异步状态轮询与 60 天长期令牌自动续期；`bskyAdapter` 补齐 `refreshSession` 会话自动续期，并在服务调用与后台排期器中持久化更新后的凭据。

## 0.1.1 — 2026-11-25

- 支持 OAuth 授权携带受校验的站内 `returnTo` 回跳地址（从 `/post` 发起授权后直接回到 `/post`），并支持 Farcaster 创作者在绑定时填入个人 Neynar API 密钥。

## 0.1.0 — 2026-11-25

- 新增主机侧多平台社交服务插件 `@pol/svc-social`，提供 `bsky`、`farcaster`、`x`、`ins` 四项服务（按居民 DID 隔离凭据、OAuth 回调、配额守门、JPEG 媒体网关与后台定时排期执行器）。
