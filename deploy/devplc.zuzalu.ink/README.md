# devplc.zuzalu.ink：测试环境的 did:zu 目录

测试环境和正式环境一一对应，在测试环境里做的每一步，就是以后正式上线要做的那一步：

| 正式 | 测试 |
|---|---|
| 目录 https://plc.zuzalu.ink（平台机器 plc-directory） | 目录 https://devplc.zuzalu.ink（平台机器 devplc），就是这里 |
| 城 https://zuchiangmai.com（`deploy/zuchiangmai.com/`） | 测试城就是预览 https://polis.exe.xyz（`deploy/polis.exe.xyz/`）；第二座测试城 https://polis2.exe.xyz 也登记在这个目录里，各城在这里互相找得到 |

| 事 | 怎么 |
|---|---|
| 目录 | did-method-zu 的目录服务器（`packages/server/service`），钉在 `deploy.sh` 的 `PLC_COMMIT`，和正式目录是同一个软件；数据在机器上的 PostgreSQL（库和角色都叫 `plc`，密码第一次装时在机器上生成，只在 `/etc/plc.env`），听 `127.0.0.1:3000`；旁边的 `plc-sequencer` 给每条操作编号（`sequencer.js`），`/export?after=<编号>` 和城的索引都靠这个编号，不跑它索引就什么也读不到 |
| 城的索引 | pol 的 `city-index`（zumind 0153），`pol --profile dev --patch deploy/devplc.zuzalu.ink/layer.json`：这一层把 dev profile 的其他行都关了，只跑索引；从 `127.0.0.1:3000/export` 读，听 `127.0.0.1:4103`，读到哪里记在 `/srv/pol-data/cities.json` |
| 一个源 | nginx 听 8000：`/cities` 给索引（索引自己答 `Access-Control-Allow-Origin: *`，各测试城的页面从自己的源来问），其余给目录。平台的代理给 https |
| 上线 | `deploy/devplc.zuzalu.ink/deploy.sh`：送 pol 的 HEAD，目录按 `PLC_COMMIT` 在机器上克隆、构建一次；`/srv/pol`、`/srv/plc` 指向在跑的那一份，数据库跨版本保留 |

本机的钥匙要能 ssh 到 devplc 才跑得了 `deploy.sh`。测试环境的机器（devplc、polis2）带平台的标签 `zuzalu`，用一把只限这个标签的钥匙进（`ssh-key add --tag=zuzalu`，本机 `~/.ssh/config` 里给这几台单独指定它）；只认 `seas4` 的钥匙进不去。共用的检出不在 main 最新时，另克隆一份来跑，别动别人的 main。机器建好那天（2026-11-20）还没有这把钥匙，第一次是经平台的 HTTPS API 在机器里执行 `remote.sh` 装上的。

测试目录里的身份只在测试环境里有，正式目录里查不到；反过来也一样。
