# @pol/svc-social

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-25

- 支持 OAuth 授权携带受校验的站内 `returnTo` 回跳地址（从 `/post` 发起授权后直接回到 `/post`），并支持 Farcaster 创作者在绑定时填入个人 Neynar API 密钥。

## 0.1.0 — 2026-11-25

- 新增主机侧多平台社交服务插件 `@pol/svc-social`，提供 `bsky`、`farcaster`、`x`、`ins` 四项服务（按居民 DID 隔离凭据、OAuth 回调、配额守门、JPEG 媒体网关与后台定时排期执行器）。
