# @pol/svc-sola

这个包自己管版本（semver），和别的包无关。

## 0.1.2 — 2026-11-26

- 只改测试：「the job runs a round at once and then on its timer」原先固定等 70 毫秒，要求 20 毫秒的定时器跑满两轮；机器忙的时候只跑得完一轮，测试就红（2026-11-26 本机 10 核、负载约 188，单跑三次两次失败，挡住了 `deploy/zuchiangmai.com/deploy.sh` 的门禁）。改成等到第二轮真的发生（最多十秒）再停，停下之后不再有新的一轮这一条照旧核对。

## 0.1.1 — 2026-11-24

- 用 `provider(..., wards)` 声明式角色权限表取代 6 处散落在处理函数内的 `need()` 校验。

## 0.1.0 — 2026-11-24

- 从 `@pol/host` 拆出独立主机服务包 `@pol/svc-sola`，保持行 id `sola` 与 `ctx.svc` 服务名不变。
