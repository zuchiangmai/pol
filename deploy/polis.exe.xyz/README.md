# polis.exe.xyz

pol 的公开预览：设备页面、主机、开发用的 did:zu 目录，同在 https://polis.exe.xyz 一个源下。机器在 exe.dev，名字 `polis`（exe.dev 的机器名至少 5 个字符，`pol` 建不了）。标签 `zuzalu`，另加 `seas4`：本机的 SSH 钥匙只认 `seas4`。

## 上线

```bash
deploy/polis.exe.xyz/deploy.sh
```

只送已提交的 HEAD。每次上线放进 `/srv/pol-releases/<提交>`，`/srv/pol` 指向当前这一份；`/srv/pol-data` 跨版本保留。

## 机器上是什么

| 路径 | 由谁答 |
|---|---|
| `/` | nginx 送设备页面（`packages/web` 构建出的 `site/`） |
| `/.well-known/` | 主机：`pol --profile dev --patch deploy/polis.exe.xyz/layer.json`，systemd 单元 `pol` |
| `/directory/` | dev profile 里的内存目录 |

## 限制

- 目录在内存里，`pol` 服务重启就清空。之前建的身份在目录里查不到了，主机上的记录还在，但验不过。正式目录（plc.zuzalu.ink）不用在这里。
- `layer.json` 关了主机的 dev：不收 did:web:localhost，也没有 .localhost 句柄。
