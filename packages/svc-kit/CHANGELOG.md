# @pol/svc-kit

这个包自己管版本（semver），和别的包无关。

## 0.1.1 — 2026-11-24

- `provider()` 新增声明式调用级权限表 `wards`（`CallWard` / `CallWards` / `ward()` / `keyWards()`），在构造期校验调用名、在调用前统一拦截校验并挂载只读权限元数据。

## 0.1.0 — 2026-11-24

- 从 `@pol/host` 拆出主机城服务共用工具库：provider、钥匙读写与探针、配额、公网地址校验与 Social Layer 凭据存储。
