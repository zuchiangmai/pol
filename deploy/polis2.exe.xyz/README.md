# polis2.exe.xyz：第二座测试城

一个网页里切多座城（zumind 0157）要两座城才试得出来：预览 https://polis.exe.xyz 是一座，这里是第二座「测试二城」。

| 事 | 怎么 |
|---|---|
| 目录 | 用测试环境的 did:zu 目录 https://devplc.zuzalu.ink（`deploy/devplc.zuzalu.ink/`），城的 DID 登记在那里，那里的城的索引也找得到它 |
| 主机 | `pol --profile dev`，层 `layer.json`：不跑开发目录，城的地址 https://polis2.exe.xyz、句柄 polis2.exe.xyz、谁都可以申请加入（`admit: open`） |
| 页面 | 构建时 `VITE_DIRECTORY=https://devplc.zuzalu.ink`；同网中继不在这里。nginx 先问主机要页面，主机按城的名片填好头部（`packages/city-head`，zumind 0173），不答就送静态的 `index.html`；`layer.json` 写了 `noindex: true`，不让搜索引擎收录 |
| 上线后的检查 | `deploy.sh` 最后 curl 页面、`zu-svc`、`pol-city`，再跑 `release-smoke.ts head`：首页的标题是城名、头部是主机填的、`robots.txt` 和 `sitemap.xml` 是主机答的 |
| 上线 | `deploy/polis2.exe.xyz/deploy.sh`，和预览的一样：只送 HEAD，每次一个发布目录，`/srv/pol-data` 留着 |

本机的 exe.dev 钥匙要能 ssh 到 polis2 才跑得了 deploy.sh：机器带标签 `zuzalu`，用只限这个标签的钥匙（见 `deploy/dev.zuchiangmai.com/README.md`）。机器建好那天（2026-11-20）还没有这把钥匙，前两次是经 exe.dev 的 HTTPS API 在机器里执行 `remote.sh` 装上的。
