# polis2.exe.xyz：第二座测试城

一个网页里切多座城（zumind 0157）要两座城才试得出来：预览 https://polis.exe.xyz 是一座，这里是第二座「测试二城」。

| 事 | 怎么 |
|---|---|
| 目录 | 用预览的 did:zu 目录 https://polis.exe.xyz/directory，城的 DID 登记在那里；预览的城的索引因此也找得到它 |
| 主机 | `pol --profile dev`，层 `layer.json`：不跑开发目录，城的地址 https://polis2.exe.xyz、句柄 polis2.exe.xyz、谁都可以申请加入（`admit: open`） |
| 页面 | 构建时 `VITE_DIRECTORY=https://polis.exe.xyz/directory`；同网中继不在这里 |
| 上线 | `deploy/polis2.exe.xyz/deploy.sh`，和预览的一样：只送 HEAD，每次一个发布目录，`/srv/pol-data` 留着 |

本机的 exe.dev 钥匙要能 ssh 到 polis2 才跑得了 deploy.sh。机器建好那天（2026-11-20）钥匙进不去（「Access denied for VM」），第一次是经 exe.dev 的 HTTPS API 在机器里执行 `remote.sh` 装上的。
