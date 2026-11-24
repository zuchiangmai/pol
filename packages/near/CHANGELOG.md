# @pol/near

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-24

- 信令 SDP 解析与卡片校验改用类型守卫与 `isValueMap`，移除 `as unknown` 强转。

## 0.1.0 — 2026-11-24

- 新包（决策 0171）：把同网（`near`）的设备面（`@pol/near/device`，`ctx.near`）和主机面（`@pol/near/host`）从内核移出合为一个两面插件包，行 id 与默认配置不变，纯搬，行为不变。
