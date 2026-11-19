# @pol/city-index

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-20

- 第一个版本（zumind 0153）：在 did:zu 目录旁边按序号接着读 `/export`，留下 DID 文档里有 `city` 服务的 DID，到城的网站问 `/.well-known/pol-city`，说的 DID 对上、名片没取消公开才列出；`GET /cities?q=&limit=` 按名字、简介、句柄和网站搜，谁都能读。网站连不上时按上次说的列 3 天。读到哪里记在文件里，重启接着读。
