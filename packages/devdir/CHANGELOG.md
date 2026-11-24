# @pol/devdir

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.1.2 — 2026-11-24

- 从 `@pol/boot/http` 引入 `listen`，不再引用 `@pol/host` 代码；行为不变。

## 0.1.1 — 2026-11-20

- 加 `GET /export`，照 did:plc 目录：`after` 是数字时按序号给后面的操作，每行一条 `{ did, cid, seq, createdAt, operation, type }`，一页最多 1000 条；没有 `after` 是按时间的旧格式。城的索引读它（zumind 0153）。

## 0.1.0 — 2026-11-18

- 第一个独立版本。开发和测试用的 did:zu 目录，可写进文件，重启不丢。
