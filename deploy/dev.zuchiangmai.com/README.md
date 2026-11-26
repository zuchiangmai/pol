# dev.zuchiangmai.com：测试环境的城

和正式的 https://zuchiangmai.com 同一套上线文件（`deploy/zuchiangmai.com/`），换一份值文件（`values.env`，就在这里，不是秘密）：

| | 正式 | 测试 |
|---|---|---|
| 机器 | sibian-os（V0.2 在上面） | devcity（从没跑过 V0.2） |
| 网站 | `https://zuchiangmai.com` | `SITE=https://dev.zuchiangmai.com` |
| did:zu 目录 | `https://plc.zuzalu.ink` | `https://devplc.zuzalu.ink`（`deploy/devplc.zuzalu.ink/`） |
| 第一次上线 | `deploy.sh --first --create-city` | `deploy.sh --fresh --create-city`：没有 V0.2 可停、可备份 |
| 城名 | 运营者定 | `Zuzalu ChiangMai 测试` |
| 搜索引擎 | 名片的「公开本城」决定 | `NOINDEX=on`：不管名片怎么说都不收录（zumind 0173） |
| 第一位协调者 | 本人有了 DID 再填，`deploy.sh --layer-only` | 同左 |

```sh
POL_VALUES=deploy/dev.zuchiangmai.com/values.env deploy/zuchiangmai.com/deploy.sh --dry-run --fresh --create-city   # 先只打印
POL_VALUES=deploy/dev.zuchiangmai.com/values.env deploy/zuchiangmai.com/deploy.sh --fresh --create-city             # 第一次
POL_VALUES=deploy/dev.zuchiangmai.com/values.env deploy/zuchiangmai.com/deploy.sh                                   # 以后每次
```

在仓库根目录跑。门禁和正式一样：在 main、已推送、`npm run verify` 过。脚本经 ssh 到 `devcity.exe.xyz`。测试环境的三台机器（devplc、devcity、polis2）带平台的标签 `zuzalu`，用一把只限这个标签的钥匙进（`ssh-key add --tag=zuzalu`，本机 `~/.ssh/config` 里给这三台单独指定它）；只认 `seas4` 的钥匙进不去。共用的检出不在 main 最新时，另克隆一份来跑，别动别人的 main。

2026-11-20 第一次上线：`--fresh --create-city`，城 `did:zu:2ym3h35tatffqrwzakphx4zr`（Zuzalu ChiangMai 测试），侧端口冒烟、切换、iroh 中继、公网地址都过；它登记在测试目录里，城的索引列得出，从预览按 `/did:zu:2ym3h35tatffqrwzakphx4zr/` 换得过去。第一位协调者还没填。

这台机器替正式上线试的是预览和本机演练试不到的：nginx 和 `locations.inc`、systemd 和加固、iroh 中继、平台的代理、真正的目录软件（不是开发用的内存目录）、侧端口冒烟和切换、`rollback.sh`。V0.2 的停机和备份（`--first`）这里试不到。
