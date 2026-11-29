# zuchiangmai.com

pol V0.3 的正式上线文件：一次上线，直接在 https://zuchiangmai.com 上替掉 V0.2（sibian-os）。在这之前只更新预览 https://polis.exe.xyz（`deploy/polis.exe.xyz/`）。这里的脚本都由运营者在自己的机器上运行；没有人运行，生产就不变。上线当天照 [RUNBOOK.md](RUNBOOK.md) 做。

## V0.2 现在怎么跑

仓库（sibian-os 的 `serve.py`、`server/`、`scripts/node/`、`docs/agents/release.md`）能看出的：

- 服务端是 Python：`~/serve.py` 加旁边的 `~/server/`，自己听 `0.0.0.0:8000`，页面和接口都由它答，前面没有 nginx。systemd 单元 `site.service`（`Type=notify`，以家目录的用户跑）。
- 页面是构建好的 `~/site`；落盘目录是 `~/hub-data`：中继的标签（`*.jsonl`）、身份的 DID 日志和见证人钥匙（`did/`，其中 `witness.key`、`city.key` 丢了就改不了迁移过的 DID）、文件（`files/`）、花园和代码网站（`sites/`）、日志链、名单。
- 同网用的 iroh 中继：`iroh-relay.service`，听 `127.0.0.1:3340`，`serve.py` 把 `/relay` 的 WebSocket 转给它。
- HTTPS 不在机器上：平台的代理把 https 转到 8000；自己装的机器用 V0.2 `install.sh --caddy` 装的 Caddy（`reverse_proxy 127.0.0.1:8000`）。
- 线上是两台全功能节点，跑同一版，由发布控制器自动发布（门禁、构建、依次发两台、回滚）。

仓库看不出、要问运营者的：

1. zuchiangmai.com 现在指向哪一台机器，DNS 和证书由谁管；HTTPS 是平台代理给的还是 Caddy。
2. 前面的代理给不给 `X-Forwarded-Proto`、`Host` 是不是原样转；SSE 长连接、100 MiB 上传在代理那一层有没有上限或超时。
3. V0.3 装在 V0.2 那台机器上（下面按这样写），还是一台新机器（那就要换 DNS，不用停 V0.2 的端口）。
4. 那台机器的 SSH 用户、`sudo` 免密、服务用户名，V0.2 的落盘目录的实际路径和大小、磁盘还剩多少。
5. V0.2 的另一台节点上线后怎么办：照旧跑 V0.2，还是一起换。
6. V0.2 的发布控制器什么时候停、由谁停（见下面「只读查到的」：它不在负责人自己的机器上）。
7. 正式的 did:zu 目录（`DID_DIRECTORY`）是否已经在线、能收创世操作。

### 2026-11-19 只读查到的（供运营者核对，不替运营者作答）

查的办法只有三样：平台的机器清单（只看）、各地址的响应头、V0.2 仓库里自己的单元文件和发布文档。没有登录任何机器。

- **哪台机器**：`zuchiangmai.com`、`www.zuchiangmai.com`、`pol.4seas.xyz` 在平台上都挂在 `sibian-os.exe.xyz` 这台机器上；另一台节点是 `localfirst-city.exe.xyz`，没有挂自己的域名。
- **四个地址**：V0.2 在这三个域名和机器自己的名字上都答整个页面，不跳转（它的 `canonical` 只管对外写哪个链接）。居民的旧身份存在他当时打开的那个地址的浏览器里。V0.3 的 nginx 是这台机器 8000 端口上的默认站点，四个地址照样都答，各地址上的旧身份各自升级；域名的绑定不用动。所以 V0.3 要装在这台机器上（第 3 条的前一种）：换一台机器的话，机器自己名字那个地址上的身份接不上。
- **HTTPS 前端**：平台的代理，转到机器的 8000，和预览站 `polis.exe.xyz` 是同一套（响应头一样）。预览站的长连接（`zu-live`）经它开了 331 秒没有断，每 15 秒一次心跳都到。上传在代理那一层的上限没有量；V0.2 的录音分段（几 MB）一直是经它传的。
- **正式目录**：`https://plc.zuzalu.ink` 在线（`/_health` 200），跨域头允许页面直接提交；现在里面一个身份都没有（`/export` 是空的）。pol 的解析器问它一个不存在的身份，得到「未登记」，归类正确。**收创世操作没有试**：那要在正式目录里永久登记一个身份，等负责人点头。
- **发布控制器**：在 `multica-4seas.exe.xyz`，是别人共享给负责人的机器，负责人的平台账号没有它的 shell，停它要找那台机器的主人。照 V0.2 的 `docs/agents/release.md`，它只在有新的 V0.2 发布、而且两台节点都还是上一版时才发布；这台换成 V0.3 以后它会拒绝并告警，不会自己把 V0.2 盖回来。保险起见仍然先停；停不了时，切换前后不要往 V0.2 的 `main` 合并。
- **值文件的草稿**（要登录核对的两项标了出来）：`PROD_SSH_HOST=sibian-os.exe.xyz`；`SERVICE_USER=exedev`（平台机器的默认用户，**未登录核对**）；`DID_DIRECTORY=https://plc.zuzalu.ink`；`V02_DATA_DIR=/home/exedev/hub-data`（V0.2 的单元文件写的是家目录下的 `hub-data`，**未登录核对**）；`V02_UNITS=site.service iroh-relay.service`；`IROH_RELAY_BIN=/home/exedev/bin/iroh-relay`（V0.2 的 `install.sh` 装在家目录的 `bin/` 下，**未登录核对**；不对也不要紧，`deploy.sh` 会下载）；`FIRST_COORDINATOR_DID` 留空。用这份草稿，`deploy.sh --dry-run --first --create-city` 在 `67b56b1` 上跑通：门禁、全量验证、构建、三份层的渲染都过，机器上的 8 段步骤只打印。

## 2026-11-22 上线记录

负责人 2026-11-22 下令（「预演的升级完成，请你开始升级正式站」），照 RUNBOOK 当天的顺序做；前一刻在演练站用正式站当时的数据完整走过一遍，数字逐项相同。

- 04:16 V0.2 还在跑时拷一份落盘目录到运营者机器外（`~/pol-backups/zuchiangmai-v02-pre-…`）。
- 04:18–04:20 `deploy.sh --first --create-city`（`4c81a0ed5514`）：城 `did:zu:qhg2xyodgman7majdi4moqzt` 登记进正式目录 `plc.zuzalu.ink`；侧端口冒烟通过；停 V0.2、备份 `/srv/pol-backups/v02-20261122T042014Z`（2466 个文件，核对一致，V0.2 数据没被改动）；切换后冒烟全部 `ok`，iroh-relay 1.3.0 从 V0.2 拷来，V0.2 的两个单元 `inactive`、`disabled`。V0.2 停的时间约一分钟。
- 04:22 备份再核对一遍、拷到机器外；从备份导出名册：63 名成员，协调者 4、策展人 6、邀请人 16，日历 361 场。
- 04:23–04:24 `--import-dry-run`：7775 条记录，拒收 0；封存 4827（等于记录数减不公开的），失败 0；文件 963；日历 361；默认应用 archive、curate、embassy、events、live、plaza；城的四把 API 密钥、Social Layer 登录都带过来；预备花园读 9 带 7。
- 04:24–04:25 `--layer-only` 真的导入，数字和空跑一样。
- 04:26 `SOLA_INTAKE=on`，`--layer-only`：Social Layer 自动收入打开。
- 句柄：`HANDLES=on`（`*.zuchiangmai.com` 的 DNS 和 exe.dev 的通配证书 2026-11-22 配好），`logan.zuchiangmai.com` 转到 `/@logan`。城自己的句柄（`cities.handle`）2026-11-29 绑定为 `zuchiangmai.com`（`layer.json` 写作 `<SITE_HOST>`，`/.well-known/zu-did` 答城 DID，DID 文档 `alsoKnownAs` 写入 `zu://zuchiangmai.com`）。

## 机器上的布局

| 路径 | 是什么 | 谁写 |
|---|---|---|
| `/srv/pol-releases/<提交>/` | 一次上线一份：`git archive` 的源码、构建好的页面 `site/`、`npm ci --omit=dev` 装的运行依赖、渲染好的 `layer.rendered.json` 和 `pol.service` | `deploy.sh` |
| `/srv/pol` | 指向现在这一份的符号链接；换版本就是换这一个链接 | `deploy.sh`、`rollback.sh` |
| `/srv/pol-previous` | 指向上一份，`rollback.sh` 退回它 | 同上 |
| `/srv/pol-data/` | 主机的数据，跨版本保留：每人一个记录库、文件、名字表、城的钥匙 `city.json`。权限 `0700`，属服务用户 | pol 主机 |
| `/srv/pol-backups/v02-<时间>/` | V0.2 落盘目录的副本、`MANIFEST.sha256`、`ABOUT`，只读 | `backup.sh` |
| `/srv/pol-snapshots/` | `/srv/pol-data` 每天一份快照，留七份，没变的文件几份共用；`last.json` 是最近一次做快照的结果，`pushed.json` 是最近一次推到机器外的结果。权限 `0700`，属服务用户（下面「备份」） | `pol-backup.service` |
| `/etc/systemd/system/pol-backup.service`、`pol-backup.timer` | 每天 21:00 UTC（清迈 04:00）做一份快照（`scripts/data-backup.ts run`），值文件填了 `BACKUP_OFFSITE` 就接着 `rsync` 到机器外 | `deploy.sh`（切换时） |
| `/etc/systemd/system/pol.service` | 主机：`node apps/cli/src/main.ts --profile host --patch …/layer.rendered.json`，听 `127.0.0.1:4100` | `deploy.sh` |
| `/etc/systemd/system/pol-iroh-relay.service` | 在地传输的 iroh 中继：听 `127.0.0.1:3340`，配置读现在这一份的 `iroh-relay.toml`；每来一个端点先问主机的 `/.well-known/pol-near/_access`。和 V0.2 的 `iroh-relay.service` 用同一个端口，单元里写了 `Conflicts=`：起这个先停那个 | `deploy.sh`（切换时，每次重启）、`rollback.sh` |
| `/usr/local/bin/iroh-relay` | iroh-relay 1.3.0（设备上 iroh 的版本）：`IROH_RELAY_BIN` 是这一版时从它拷来，不然从 GitHub 下载、按钉死的 SHA-256 核对 | `deploy.sh` |
| `/etc/nginx/sites-enabled/pol` | `nginx.conf`：听 8000（V0.2 原来的端口），页面加 `/.well-known/` 转主机；页面本身、`/robots.txt`、`/sitemap.xml` 也先问主机，主机按城的名片填好头部（下面「搜索引擎和链接预览」），`/relay`、`/ping` 转 iroh 中继；`/.well-known/pol-near` 把前面代理给的 `X-Forwarded-For` 原样转给主机（主机凭它的最后一段认设备在哪个网络，只信本机来的），`/.well-known/pol-near/_access` 对外是 404（只有本机的中继直接问主机）；具体路径在每份上线自带的 `locations.inc` | `deploy.sh`（切换时） |
| `/etc/nginx/sites-enabled/pol-smoke` | `nginx-smoke.conf`：只在切换前的冒烟检查时有，`127.0.0.1:8090` | `deploy.sh`（查完就删） |
| `/etc/nginx/conf.d/pol-limits.conf` | `limits.conf`：按来源地址限写入和登录中转的频率（下面「限流和连接数」）；两个站点的 `locations.inc` 都用它 | `deploy.sh`（冒烟和切换时） |
| `/etc/nginx/nginx.conf` | 发行版自带的；`deploy.sh` 只把 `worker_connections` 提到 8192（原来更大就不动）、加 `worker_rlimit_nofile 65536` | `deploy.sh`（装好以后每次） |

前端选 nginx，和预览一样：V0.2 没有反向代理，是 Python 自己答。把 nginx 放在 V0.2 原来的 8000 端口上，前面不管是平台代理还是 Caddy 都不用动，切换只是 8000 上换了一个答话的。机器前面没有 HTTPS 时，用这里的 `Caddyfile`（和 V0.2 的 `--caddy` 一样，最小的一层：拿证书、HTTP 转 HTTPS、整条转给 nginx）。

## 和预览一样的、不一样的

一样：同一个源下放页面和主机；`/assets/` 永久缓存、页面和 `/sw.js`、`/precache.json` 每次都问；上一份的文件留在新一份旁边；Node 版本和安装方式；每次上线一个目录、一个符号链接；数据目录跨版本。

| | 预览 polis.exe.xyz | 正式 zuchiangmai.com |
|---|---|---|
| profile | `dev`（关掉 `devdir` 与索引，见 `deploy/polis.exe.xyz/README.md`） | `host`，另插 `garden` 一行（dev profile 里才有） |
| did:zu 目录 | 测试目录 `https://devplc.zuzalu.ink`（页面直连；`/directory/` 308 转发兼容旧构建） | 正式目录 `<DID_DIRECTORY>`，页面直接去；没有 `/directory/` |
| DID 方法 | did:zu；`dev: false` | 同左；不收 did:web:localhost，没有 `.localhost` 句柄 |
| 名字 | `/@名字`，不发句柄 | 值文件 `HANDLES=on` 时每个名字也是句柄 `<名字>.zuchiangmai.com`（负责人 2026-11-21「做法1」，见下面「句柄」）；空着只有名字 |
| 城 | 第一次启动自己建（`create: true`） | `create: false`；城只在第一次上线用 `--create-city` 建一次，钥匙在 `/srv/pol-data/city.json` |
| 准入 | `open`：申请就准入 | `manual`：协调者准入 |
| 第一位协调者、城名 | 写死在 `layer.json` | 占位 `<FIRST_COORDINATOR_DID>`、`<CITY_NAME>`，由运营者的值文件填（zumind 0141） |
| 上限 | 文件 100 MiB，记录投递 8 MiB；配额照 garden 默认 | 同左，写明在 `layer.json`：居民 200 MB、非居民 10 MB；nginx 收 110 MiB |
| 上线前检查 | 无，上线后 curl 两下 | 干净、在 main、已推送、`npm run verify`；新一份先在侧端口冒烟，过了才切换 |
| 回滚 | 无 | `rollback.sh`：一步退回上一份；`--to-v02` 退回 V0.2 |
| 备份 | 预览机上每天一份快照（`deploy/polis.exe.xyz/pol-backup.timer`，手工装） | 切换前 `backup.sh` 复制 V0.2 的落盘目录，带校验清单；`/srv/pol-data` 每天一份快照（`pol-backup.timer`，`deploy.sh` 装），可推到机器外（下面「备份」） |
| systemd 加固 | 无 | 照 V0.2 的 `site.service`：只写 `/srv/pol-data`，`UMask=0077` 等；iroh 中继同样加固，什么都不写 |
| 城的服务 | dev profile 照 `pol-host` 组合包：`ai`、`stt`、`art`、`link`、`geo` 关着 | `layer.json` 打开 `ai`、`stt`、`art`、`link`、`geo`，配置照默认；`ai`、`stt`、`art` 的钥匙是城自己的（导入从 V0.2 带过来，或协调者在大使馆配），环境变量里没有，没有钥匙时只给协调者看（`packages/host/src/plugins/svc-kit.ts`） |
| 在地传输 | `near` 一行开着（dev profile 本来就开，`layer.json` 再写一遍）；iroh 中继 `pol-iroh-relay`，二进制从 GitHub 下载 | `near` 一行由 `layer.json` 打开；iroh 中继 `pol-iroh-relay`，二进制优先拷 V0.2 机器上已有的那一个（`IROH_RELAY_BIN`） |

## 运营者要填的值

写在仓库外的值文件里（默认 `~/.config/pol/zuchiangmai.com.env`，模板 `values.example.env`）。都不是秘密：城的钥匙在机器上生成，不出机器。

| 占位 | 是什么 | 用在 |
|---|---|---|
| `<PROD_SSH_HOST>` | 生产机器的 SSH 目标（`用户@主机` 或 `~/.ssh/config` 的 Host） | `deploy.sh`、`rollback.sh` |
| `<SERVICE_USER>` | 主机运行用的系统用户，`/srv/pol-data` 归它 | `pol.service`、`deploy.sh` |
| `<DID_DIRECTORY>` | 正式 did:zu 目录的 https 源；页面构建和主机都用它 | `layer.json`、页面构建 |
| `<CITY_NAME>` | 城的名字，主机以城的名义签（zumind 0141 的 polis，或负责人另定） | `layer.json` |
| `<FIRST_COORDINATOR_DID>` | 第一位协调者的 did:zu，可多个，逗号隔开。身份要在正式目录里：本人在 V0.3 上线后升级或新建才有，所以第一次上线可以留空（`FIRST_COORDINATOR_DID=`，任命名单为空），本人有了 DID 再填上，跑 `deploy.sh --layer-only` | `layer.json` |
| `<V02_DATA_DIR>` | V0.2 落盘目录的绝对路径（仓库里默认是服务用户家目录下的 `hub-data`）。从没跑过 V0.2 的机器（替身）空着，第一次上线用 `deploy.sh --fresh` | `deploy.sh --first` |
| `<V02_UNITS>` | V0.2 的 systemd 单元，空格隔开（仓库里是 `site.service iroh-relay.service`）。V0.2 的 `iroh-relay.service` 在跑而不在这里时，`deploy.sh --first` 不往下走：它占着新中继要的 `127.0.0.1:3340` | `deploy.sh --first`、`rollback.sh --to-v02` |
| `IROH_RELAY_BIN`（可空） | 机器上 V0.2 自己的 iroh-relay，如 `/home/<SERVICE_USER>/bin/iroh-relay`。是 1.3.0 就拷到 `/usr/local/bin/iroh-relay`，不下载；空着、不在、版本不对，就从 GitHub 下载 1.3.0，SHA-256 对不上就停 | `deploy.sh` |
| `<V02_IMPORT_KEEP>` | 导入用的 V0.2 数据副本（机器上，服务用户读得到；RUNBOOK「导入 V0.2 的数据」第 3 步是 `/srv/pol-upgrade/v02`） | `layer.json` 的 `upgrade` 一行 |
| `<V02_CITY>` | V0.2 城号（64 位十六进制，`export-roster.mjs` 打出的 `city`） | 同上 |
| `<V02_ROSTER>` | `export-roster.mjs` 导出的名册，放在机器上的路径 | 同上 |
| `<V02_CITY_KEYS>` | 可空。V0.2 的 `cities/<城号>.json`（城的 API 密钥），拷到机器上、只给服务用户读的路径（RUNBOOK「导入 V0.2 的数据」第 3 步）。填了，导入把 DeepSeek、Soniox、OpenRouter 的钥匙带给 `ai`、`stt`、`art`（justoneapi 存着等以后的服务），只在 V0.3 这边还没有时带 | `upgrade` 一行的 `keys` |
| `<V02_SOLA_CRED>` | 可空。V0.2 的 `sola/<城号>.cred.json`（城在 Social Layer 的登录），同上。填了，导入在 V0.3 还没登录时带过来；替身、演练不填，免得测试的活动发到真的组里 | `upgrade` 一行的 `sola` |
| `<V02_PREPARED>` | 可空。V0.2 运营者替人预备的花园（V0.2 `site.service` 的 `SIBIAN_PREPARED_GARDENS`，在 V0.2 数据之外）拷到机器上的目录（RUNBOOK「导入 V0.2 的数据」第 3 步是 `/srv/pol-upgrade/prepared`）。填了，V0.2 在 `/@<号>/` 显示的那些，照本人的花园带过来，本人后来自己发了花园的不带（zumind 0169）；空着，这些地址打不开 | `upgrade` 一行的 `prepared` |
| `SOLA_INTAKE` | `on` 时打开城的 Social Layer 一行（`sola`）和它的自动收入；空着（默认）或 `off` 时这一行照 `pol-host` 组合包关着。不要钥匙。渲染数据副本（`--data`：侧端口、`--import-dry-run`）时自动收入总是关着 | `layer.json` 的 `sola` 一行 |
| `NOINDEX` | `on` 时整个站不让搜索引擎收录，不管名片怎么说（`head` 一行的 `noindex`，zumind 0173）：替身、测试环境用（它们的值文件写 `on`）。正式上线空着（或 `off`）：由大使馆的「公开本城」决定 | `layer.json` 的 `head` 一行 |
| `BACKUP_OFFSITE`（可空） | 每天的快照推到哪里：`rsync` 的目标 `[用户@]主机:路径`，以服务用户经 SSH 推。空着（默认）快照只在这台机器上。**推到哪里由负责人定**；填之前照下面「备份」把服务用户的 SSH 钥匙和对方的主机钥匙准备好 | `pol-backup.service` |
| `SITE`（可不写） | 网站的源。正式上线不写，就是 `https://zuchiangmai.com`；替身机器（演练）写自己的。层里主机认的来源、登录页、城的地址（DID 文档里的 `pol` 服务）都是它（`layer.json` 写作 `<SITE>`，`render-layer.ts --site`），最后查的公网地址也是它，脚本就不去问真的域名 | `layer.json`、`deploy.sh`、`rollback.sh` |

导入用的名册必须是这一次上线的检出里的 `packages/upgrade/scripts/export-roster.mjs` 导出的：旧的导出没有 `listed`、`defaults`、`trashed`、`sola`，日历会是空的（报告的 `as.listedKnown`、`defaultsKnown`、`skips.known` 是 `false`）。上线前可以先拿 V0.2 的公开记录在自己的机器上空跑一遍（RUNBOOK「上线前：用公开记录空跑一遍」，`packages/upgrade/scripts/fetch-public.mjs`）。

三个 `V02_` 都空着（或不写）时，`upgrade` 一行不进渲染好的层，照 `pol-host` 组合包关着；填就三个都填，只填一部分会报错。`V02_CITY_KEYS`、`V02_SOLA_CRED`、`V02_PREPARED` 各自可空，只在三个都填了时才收。导入怎么做、什么时候做见 RUNBOOK「导入 V0.2 的数据」；`deploy.sh --import-dry-run` 在数据副本上先演一遍。

### 链接截图（`shot`，交给城开关，默认关）

`shot` 一行（`packages/svc-shot`）要机器上有无头浏览器。`deploy.sh` 第 5 步装它：Chrome for Testing 的 `chrome-headless-shell`，版本和 zip 的 SHA-256 钉在脚本顶上（`SHELL_VERSION`、`SHELL_SHA256`），装在 `/opt/chrome-headless-shell-linux64/`（root 所有，服务用户能读能执行；`pol.service` 的 `ProtectHome=yes` 挡的是 `/home`，不挡 `/opt`）。目录里的 `.pol-version` 写着装的版本和校验和，和脚本里的一样、浏览器也起得来，就什么都不下载。浏览器要的库和字体（`SHELL_PACKAGES`，含中日韩字体）缺哪个才 `apt-get` 装哪个。只有 x86_64 有这个构建，别的机器上这一步只说一句，`shot` 开不了。

装好以后，以服务用户在临时单元里让浏览器打印一次 `about:blank`（和主机启动这一行时的检查一样，`packages/svc-shot` 的 `checkStarts`）：不带沙箱起不来，上线就停（库不全、文件坏了）。再照层里 `sandbox` 的值试沙箱，结果只打印、不停：

- `layer.json` 给 `shot` 写了 `browser` 和 `"sandbox": true`，`switch` 的 `offer` 里有 `"shot": false`：默认关，协调者在大使馆「主机服务」里打开。
- 浏览器的沙箱要非特权用户命名空间：Chromium 的命名空间沙箱建用户、进程号、网络三种（`sandbox/linux/services/namespace_sandbox.cc`）。负责人 2026-11-27 定「放开三种」：`pol.service` 写 `RestrictNamespaces=user pid net`，别的种类照旧禁，单元其余设置不动，沙箱保留。
- Ubuntu 24.04 起内核默认用 AppArmor 挡没有配置文件的程序建用户命名空间（`kernel.apparmor_restrict_unprivileged_userns` 为 1）。`deploy.sh` 在这个值为 1 时装 `/etc/apparmor.d/pol-chrome-headless-shell`：照 Ubuntu 给 Chrome 的写法，不限制，只多给 `userns`，只管 `/opt/chrome-headless-shell-linux64/chrome-headless-shell`；内容一样就不重写，每次都重新载入。为 0 或没有这一项就跳过。
- 带沙箱仍起不来时，`deploy.sh` 打印一行 `ERROR (网页截图)`，不停上线（这一行默认关），也不改成关沙箱。协调者打开「网页截图」时主机试着起浏览器、起不来就关回去，大使馆说这台服务器上没有可用的截图浏览器、要由运营者处理，不会开着却截不了图。
- 图写进 `/srv/pol-data/blobs/`，截图的记号在 `/srv/pol-data/shot/`；浏览器的一次性配置目录建在系统临时目录（`PrivateTmp` 下），用完就删。
- 机器的 DNS 若把域名解析到 `198.18.0.0/15` 这类保留地址（一些代理的 fake-ip 模式），闸会全部拒绝：它只放公网地址。
- 换浏览器版本：改两处的 `SHELL_VERSION` 和 `SHELL_SHA256`（这里和 `deploy/polis.exe.xyz/install.sh`），SHA-256 是自己下载 `https://storage.googleapis.com/chrome-for-testing-public/<版本>/linux64/chrome-headless-shell-linux64.zip` 算的（Google 在响应头 `x-goog-hash` 里给 MD5，可以对一下）；下一次上线换掉旧的。

`scripts/render-layer.ts` 把 `layer.json` 里整串是 `<名字>` 的值换掉，缺一个、形状不对（目录不是 https、DID 不是 did:zu）就报错，不出文件；渲染好的层再经 `parseLayer` 校验。

## 备份

`pol-backup.timer` 每天 21:00 UTC 起 `pol-backup.service`（错过了开机后补），以服务用户跑 `/srv/pol/scripts/data-backup.ts`：

1. `run /srv/pol-data /srv/pol-snapshots`：每个 SQLite 文件用 SQLite 的在线备份接口一次取完（城的目录 `catalog.sqlite` 最先，之后的人的库只会比它新，从快照起的主机只补后来的），其余文件照拷；和上一份一样的文件用硬链接共用，只留七份。每份带 `MANIFEST.sha256`，文件只读。
2. `push /srv/pol-snapshots <BACKUP_OFFSITE>`：值文件填了目标，就 `rsync -aH --delete` 把七份整个镜像过去（硬链接照旧，对方也只占约一份多的地方）；没填就什么也不发，`pushed.json` 写 `"to": null`。

快照里有城的钥匙 `city.json`：只有服务用户读得到，推到的地方也要按密钥保管。

查：`sudo cat /srv/pol-snapshots/last.json /srv/pol-snapshots/pushed.json`，`systemctl list-timers pol-backup.timer`，失败看 `systemctl status pol-backup.service`、`journalctl -u pol-backup`。马上做一份：`sudo systemctl start pol-backup.service`。

推到机器外（负责人定目标以后）：

1. 【运营者】给服务用户一把 SSH 钥匙（`sudo -u <SERVICE_USER> ssh-keygen -t ed25519 -N "" -f ~<SERVICE_USER>/.ssh/id_ed25519`），把公钥放进目标机器上那个账号的 `authorized_keys`；
2. 【运营者】以服务用户连一次，把对方的主机钥匙存进 `known_hosts`（单元里问不了，`ssh -o BatchMode=yes`）：`sudo -u <SERVICE_USER> ssh <用户@主机> true`；
3. 值文件写 `BACKUP_OFFSITE=<用户@主机>:<路径>/`，`deploy.sh --layer-only` 不重装单元，要下一次完整上线才生效；急的话照 `pol-backup.service` 的样子手工改 `/etc/systemd/system/pol-backup.service` 再 `daemon-reload`。

恢复：先停主机（`sudo systemctl stop pol`），在 `/srv/pol` 下以服务用户 `node scripts/data-backup.ts verify /srv/pol-snapshots/<时间>` 核对，再 `restore /srv/pol-snapshots/<时间> <空目录>`，把空目录换到 `/srv/pol-data` 的位置（属服务用户、`0700`），再启动。快照里的目录标着「没关」：主机起来时把每个人的库和目录对一遍，只补目录缺的，不整个重填。

冒烟检查的数据副本（`/srv/pol-smoke`）用同一个脚本的 `copy`：SQLite 文件经备份接口取，`blobs/` 下的文件硬链接（文件只整个换、不就地写），其余照拷；不再 `cp -a` 正在写的文件，也不再整拷一遍文件占两倍的盘。

## 限流和连接数

- `limits.conf`（装到 `/etc/nginx/conf.d/pol-limits.conf`）按来源地址限频率。来源是 `X-Forwarded-For` 的最后一段，就是平台代理写的那一段（主机认同网也用它）；没有就用对端地址。写入（`POST zu-recs`、`PUT zu-blob/`、`POST zu-svc/`）每个地址每秒 20 个、一次可以多来 200 个；登录中转（`zu-relay/`，等登录的设备每秒问一次）每秒 20 个、多来 100 个。读和比差别（`zu-diff`）不限：主机重启后所有设备会同时对账。超了 nginx 回 503，设备当作「忙」，过一会儿再送。会场的 Wi-Fi 让几百台设备共用一个地址，所以限得宽：挡的是一台机器刷主机，不是一群人用。
- 每台设备的 `zu-live` 长连接在 nginx 上占两个连接（设备的、转给主机的），发行版默认每个 worker 768 个，几百台设备就满了。`deploy.sh` 把 `/etc/nginx/nginx.conf` 的 `worker_connections` 提到 8192、加 `worker_rlimit_nofile 65536`，下次 reload 生效。
- 主机这边：同时打开的人的库最多 `maxOpenStores` 个（`records` 一行，默认 4000，每个占 3 个文件句柄，`pol.service` 给了 65536 个；跨的人比这多的查询边开边关，慢一些）；主机还没有库的人，一次最多新开 `newPeopleBurst` 个（默认 600），之后每小时 `newPeoplePerHour` 个（默认 1200），超了那人的记录回「忙」，设备过一会儿再送（`packages/host/src/storage.ts`）。

## V0.2 的地址

外面的链接还指着这些（V0.2 的 `server/handler.py`、`server/sites.py`、`src/sw.js`、各应用的分享链接）。每一条在 V0.3 是三种答法之一（`locations.inc`）：

| V0.2 的地址 | 是什么 | V0.3 |
|---|---|---|
| `/`、`/passport` | 首页、护照 | 照常：页面 |
| `/@<名字>` | 人名下的花园页 | 照常：页面画 `/@名字` |
| `/@<名字>/<地块>/…` | 花园的地块、播客的节目页、代码网站 | 页面（画这个人的页；V0.2 地块的内容没有搬过来） |
| `/@<名字>/<地块>/feed.xml` | 播客订阅 | `503`，`Retry-After: 86400`：播客应用遇到 404、410 会退订，503 只是暂时不在。V0.3 不做播客应用（决定 0167），主机的 `feed` 服务也已移除，这个地址以后怎么答**待负责人定** |
| `/events/<编号>` 和其他内置应用 `/<应用>/…`（archive、bulletin、clock、curate、echo、embassy、events、garden、health、health-desk、live、local、plaza、sola、tape） | 活动页等应用页 | 页面：换成装着的同名应用 `/app/<id>/…`，后面的路径、`?`、`#` 都留着；还没装的，等城的默认安装一会儿，再不来就说「未安装此应用」、给去工坊的路（`packages/client/ui-layout/src/addresses.ts`）。友人、睡眠（`/friends`、`/sleep`）不做了（zumind 0167），黑客松、助手、播客（`/hack`、`/aide`、`/podcast`）负责人 2026-11-21 也定了不做，都答「找不到这一页」 |
| `/identity`、`/kiln`、`/hall`、`/polis`、`/agora`、`/link` | V0.2 的身份、工坊、大厅、大使馆和工坊的旧名、电脑的登录码 | 页面：换成 `/me`、`/workshop`、`/settings`、大使馆、`/workshop`、`/give`（`#` 留着）；`/kiln/<应用>` 是工坊里这个应用的页 `/workshop/<应用>` |
| `/log` | V0.2 的日志 | `302` 到 `/notes` |
| `/join/<城>#<钥匙>`、`/passport/join/<城>#<钥匙>` | 邀请链接 | 页面：护照的加入页 `/passport/join/<城>`，`#` 后的邀请码交给护照。城不是 DID 的（V0.2 的邀请）由页面说「这个地址是城邦旧版（V0.2）的」 |
| `/visit/<城>`、`/passport/visit/<城>` | 城的地址 | 页面：护照里这座城，同上 |
| `/proof`、`/square`、`/saved.html` | 证明页、花园广场、存下的页 | `410`，说明页 |
| `/u/<号>/did.jsonl`、`did-witness.json`、`whois.vp` | 人的 did:webvh 文档 | `410` JSON。V0.2 的身份不再能在网上解析；设备上的升级读的是本机的钥匙环，不靠它（zumind 0134：主机侧「只读地提供 V0.2 的封存」做好后改由它答） |
| `/p/<号>/did.jsonl`、`vc`、`status/1` | 城的 did:webvh、凭证、状态表 | `410` JSON，同上 |
| `/files/<指纹>`、`/sites/<号>/<指纹>` | 按指纹的文件、花园文件、播客音频 | `410` JSON。不从备份直接送：V0.2 送之前要查认领、封禁、草稿，nginx 查不了。等升级插件的主机侧 |
| `/relay`、`/ping` | 同网传东西的 iroh 中继（WebSocket）、iroh 在浏览器里量到中继的往返 | 照旧：转给本机的 iroh 中继 `pol-iroh-relay`（`127.0.0.1:3340`）。在地传输的其余部分换了地址：`/.well-known/pol-near` |
| `/hub/`、`/relay/<名字>`、`/near`、`/drop`、`/geo`、`/_node`、`/ns`、`/log/`、`/l10n/`、`/ai/`、`/stt/`、`/watcher/`、`/did/stamp`、`/pod/platform`、`/live/view`、`/city/keys` | V0.2 服务器的接口 | `410` JSON：`{"err":"gone",…}`，不回页面 |
| `/.well-known/sibian`、`/.well-known/api-catalog` | V0.2 的自我介绍 | `410` JSON，指向 `/.well-known/zu-svc` |
| `/manifest.webmanifest`、`/icon-*.png` | V0.2 的 PWA 清单和图标 | V0.3 的，同一个地址（`apps/web/public/`）：装在主屏上的照旧打开 `/` |
| `/sw.js` | service worker | V0.3 的，接管 V0.2 的（下一节） |
| `/assets/…` | V0.2 的带指纹文件 | `404`（V0.2 的页面切换后很快被换掉） |

## V0.2 设备上的 service worker

V0.2 和 V0.3 在同一个源下，都在 `/sw.js` 注册、作用域都是 `/`。一台装过 V0.2 的设备，切换以后：

1. 第一次打开：V0.2 的 worker 还管着，城邦的页面它不上网，直接给存着的 V0.2 首页。V0.2 的页面这时去问 `/hub/` 这些接口，得到 410，显示连不上。几秒钟的事。
2. 同一次导航，浏览器照规定去查 `/sw.js`（主脚本绕过 HTTP 缓存；nginx 也给 `no-cache`）。字节不同，就装 V0.3 的 worker：它取 `/precache.json` 列的文件，`skipWaiting()`，接手时 `clients.claim()`，开着的页面从此归它管。
3. V0.3 的 worker 接手时看到了 V0.2 的版本缓存，就知道这时开着的页面都是 V0.2 的：它把每一页当场重新载入（`client.navigate`），经它上网取页面，就是 V0.3 了（负责人 2026-11-21：「切换后…让旧页面立刻刷新」）。2026-11-21 的演练里没有这一步：V0.2 自己的 `src/lib/fresh.js` 只在不打断人的时候才重新载入（在后台，或切回前台十五秒内没动手），一直在用的人就停在一个每个请求都是 410、什么都不提示的旧页面上。之后 V0.3 自己的新版本不会这样整页重载：那时已经没有 V0.2 的缓存，页面照它的 keepFresh 挑安静的时候载入。
4. V0.3 的页面读 V0.2 留在 IndexedDB 里的钥匙环（`sibian-os-keys`）和记录库（`os` 等），由升级插件迁移（zumind 0134）。**这些库谁也不删**：V0.3 的 worker 不碰 IndexedDB；nginx 不发 `Clear-Site-Data`（它的 `"storage"` 会连 IndexedDB 一起清掉）；部署脚本不碰客户端。

V0.2 的缓存（`sibian-<版本>` 几份、`versions-v1`、`media-v1`）占地方，存储吃紧时浏览器按源整体清除，会连 IndexedDB 一起清掉，正是升级要读的东西。所以 V0.3 的 `apps/web/public/sw.js` 在接手时删掉 V0.2 的版本缓存（已改，`apps/web/test/sw.test.ts` 卡住）：

```js
// What V0.2 (sibian-os) kept at this origin: its release caches and its list of them.
// Its IndexedDB is not touched here: the upgrade reads it.
const V02_CACHE = (name) => name.startsWith("sibian-") || name === "versions-v1";

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (V02_CACHE(name)) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});
```

`media-v1`（V0.2 按指纹存的图片）先留着：升级插件也许要从里面取图；等升级插件定了再删（**待负责人定**）。

退回 V0.2 时反过来：V0.2 的 `/sw.js` 字节不同，浏览器装回 V0.2 的 worker；它接手时只删 `sibian-` 开头的缓存，V0.3 的 `pol-page-v1` 留着不碍事，两边的 IndexedDB 都在。

### ZuTalk 字幕额度的转发（`zutalk`，开着）

协调者在工坊「ZuTalk」里给居民分配字幕额度，签的是 `talk/grant` 记录（写给本城）。浏览器不能直接把它交给 ZuTalk 服务器（`zutalk-server` 不答跨源请求），所以由主机的 `zutalk` 一行转交：它看本城的 `talk/grant`，只转签名时在任的协调者签的，逐条 `POST` 到 `https://zutalk.exe.xyz/grants`，转成功的记在 `/srv/pol-data/zutalk/<城>.json`，失败的每分钟重试。这一行默认关，这里打开。

ZuTalk 服务器只收它自己名单里的签名者：`zutalk.exe.xyz` 上 `/etc/zutalk-server/server.env` 的 `ZUTALK_COORDINATORS`（逗号分隔的 DID）。不在名单上的，服务器回 403，这一行照样每分钟重试，名单补上后自动送到。本城的协调者有变动，要同步改那份名单。

### 在 www 上用过 V0.2 的设备

V0.2 当年在 `www.zuchiangmai.com` 也能打开。在 www 打开过的浏览器，那个源上留着 V0.2 的 worker。切换以后 www 的每个地址被句柄规则 302 到 `/`，浏览器查新 worker 时拿到的 `/sw.js` 也是跳转，而跳转来的 worker 脚本浏览器一律不收，于是一直停在 V0.2（issue #108）。现在 `handles.conf` 给 www 单开一个 server（名字精确，排在句柄的通配之前）：`/sw.js` 直接答 `www-sw.js`，它删掉 V0.2 的版本缓存、注销自己、把开着的页面重新载入；别的路径一律 301 到本站同一路径。这些设备下次打开就到了本站，要在本站重新登录或从别的设备连接一次；www 源上的 IndexedDB 不动。只在 `HANDLES=on` 时装上（现在是）。

## 搜索引擎和链接预览

搜索引擎和链接预览读到的页面头部取自城的名片（zumind 0173），由主机在发出时填，不由上线时的取值填：名片在大使馆「城的资料」里改了，下一次请求就是新的，不用重新上线。

| 名片 | 页面头部 |
|---|---|
| name | `<title>`、`og:site_name`、`og:title`；首页另有 JSON-LD `WebSite`（name、url）。空着时标题保持构建出来的「Polis」 |
| tagline（副标题，zumind 0180） | 只在首页 `/`：`<title>`、`og:title` 是「name · tagline」；别的页面仍只有 name，`og:site_name` 和 `WebSite` 的 name 也只有 name。每一页另有 `<meta name="pol:tagline">`，给页面启动后给首页起同样的标题。空着就没有 |
| about | `<meta name="description">`、`og:description`；空着就没有 |
| logo | `og:image`：`/.well-known/pol-head/logo?v=<版本>`，带版本的地址永久缓存。标志是正方形的 PNG 或 JPEG、边长至少 8 时（搜索引擎认的小图标，zumind 0180），每一页的 `<link rel="icon">` 也指向这个地址，带 `type`；大使馆从此把标志存成这样。以前存的 WebP 标志、别的形状的标志不当小图标，这一行一个字节都不动 |
| listed（「公开本城」）关掉，或值文件 `NOINDEX=on` | `<meta name="robots" content="noindex">`、回应头 `X-Robots-Tag: noindex`，`/sitemap.xml` 不列地址；`/robots.txt` 不写 `Disallow`（挡了抓取，搜索引擎就读不到 noindex） |

另外每页都有 `og:type`、`og:url`、`twitter:card`；只在首页 `/` 有指向站点根的 canonical。站点地址取 `cities` 一行的 `endpoint`（`<SITE>`）。没有能当小图标的标志时，小图标仍是 pol 的 `/icon-192.png`；手机主屏的图标（`apple-touch-icon`、`manifest.webmanifest`）一直是 pol 的。除了这些，页面的每个字节和构建出来的一样，service worker 存下的页面也照样能启动。

怎么送：`locations.inc` 里 `location = /index.html` 把页面请求交给主机的 `/.well-known/pol-head/page`（`/` 经 `index`、别的页面经 `location /` 的 `try_files` 都落到这里），原来的地址放在 `X-Original-URI`。连主机 1 秒、等回答 3 秒；主机不答、超时，或回的不是 200（没有 `head` 一行的旧主机回 404），nginx 退回磁盘上构建好的 `index.html`。磁盘上有的文件照旧由 nginx 直接发。`/robots.txt`、`/sitemap.xml` 交给主机，主机不答时回 404，不回首页。主机那一侧是 `packages/city-head`，它在加载时读一次这一份上线的 `site/index.html`（`layer.json` 的 `head.page`，相对主机的工作目录 `/srv/pol`）；读不到时这一行起不来，日志里有一条警告，nginx 照旧退回静态页面。

上线脚本的冒烟带 `--head`：首页和 `/@smoke-check` 的标题是 `pol-city` 说的城名（`pol-city` 给了副标题时，首页是「城名 · 副标题」），头部有 `og:type`，首页有 canonical；名片取消公开时有 noindex；主机的标志能当小图标时，两页的 `rel="icon"` 指向它，不能当时不指向它；`/robots.txt`、`/sitemap.xml` 是主机答的。`rollback.sh` 的冒烟不带它：退回的那一份可能比这件事早。

## 演练

```sh
scripts/rehearse-release.sh
```

在开发机上跑，只用 127.0.0.1，自己找空端口（避开 4100–4113、5173–5190、8970–8981）：构建一次；用一次性的值渲染正式的层，并确认留着占位、目录不是 https 的层会被拒；从正式的层以 `host` profile 起主机（只把端口、数据目录换到临时目录，另加一个本机的目录代替正式目录），第一次带 `--create-city`；`vite preview` 送页面；冒烟检查：页面 200、`zu-svc`、城的 DID 文档能解析、新建一个身份、写一条记录再读回来、名单上的协调者被准入并任命；照正式的样子重启再查，任命只签一次；照 `deploy.sh` 的侧端口做法，在数据副本上另起一份再查；在一个假的 V0.2 落盘目录上跑 `backup.sh` 的备份、核对、恢复；最后全停，临时目录和这次生成的构建产物都删掉，`git status --ignored` 前后一样。

演练查不到的：nginx 的配置（本机没有 nginx；`deploy.sh` 在机器上 `nginx -t`，侧端口的冒烟带 `--headers` 查缓存头、带 `--head` 查主机填的页面头部）、页面头部（演练用 `vite preview` 送页面，不经主机；`head` 一行找不到 `site/index.html`，启动时记一条警告，其余照常）、systemd、iroh 中继（`deploy.sh` 切换后查它在跑、`_access` 对没人挂着的端点答 `false`）、正式目录、前面的代理。

## 文件

| 文件 | 是什么 |
|---|---|
| `layer.json` | 正式的配置层，带占位；`upgrade`、`sola` 两行由值文件决定开不开 |
| `values.example.env` | 运营者的值文件模板 |
| `pol.service` | 主机的 systemd 单元 |
| `pol-iroh-relay.service`、`iroh-relay.toml` | 在地传输的 iroh 中继：单元和它的配置（V0.2 的限速；放行由主机的 `/.well-known/pol-near/_access` 定） |
| `nginx.conf`、`locations.inc` | 正式的 nginx 站点和它的路径规则 |
| `nginx-smoke.conf` | 切换前冒烟用的侧端口站点 |
| `limits.conf` | nginx 的限流（http 层，装进 `conf.d`），两个站点共用 |
| `pol-backup.service`、`pol-backup.timer` | 每天的数据快照，可推到机器外 |
| `v02-gone.html` | V0.2 旧链接的说明页 |
| `Caddyfile` | 机器前面没有 HTTPS 时的最小前端 |
| `deploy.sh` | 上线：门禁、构建、上传、侧端口冒烟、（第一次）停 V0.2 和备份、切换、再查；`--layer-only` 只换线上这一份的配置层；`--dry-run` 打出所有远端命令不执行 |
| `rollback.sh` | 一步退回上一份，或 `--to-v02` 退回 V0.2 |
| `backup.sh` | 复制 V0.2 的落盘目录，校验清单，核对和恢复 |
| `RUNBOOK.md` | 上线当天的步骤 |
| `../../scripts/render-layer.ts` | 填占位、出渲染好的层 |
| `../../scripts/release-smoke.ts` | 冒烟检查 |
| `../../scripts/rehearse-release.sh` | 演练 |

## 句柄

照 Zu 协议（`specs/map.md`），人在本城可读的身份是句柄 `<名字>.zuchiangmai.com`，协议里写成 `zu://logan.zuchiangmai.com`（负责人 2026-11-21：「我建议做法1来设计」）。`zu://zuchiangmai.com/@logan` 不是协议的写法：`zu://` 后面是人，斜杠后面只接记录类型。

要四样都齐，句柄才算数：

1. **DNS**：`*.zuchiangmai.com` 指到这台机器（Cloudflare 上一条通配记录，和 `zuchiangmai.com` 指向同一处；机器在 exe.dev 上时是 CNAME 到它的 `<vm>.exe.xyz`）。
2. **证书**：前端给 `*.zuchiangmai.com` 也签证书。exe.dev：`ssh exe.dev domain add --wildcard <vm> zuchiangmai.com`（要有 domain 权限的钥匙）；自己装的 Caddy：通配证书要 DNS 验证（Cloudflare 的 API 令牌），`Caddyfile` 里加 `*.zuchiangmai.com` 一段，和 `zuchiangmai.com` 一样转给 `127.0.0.1:8000`。
3. **值文件** `HANDLES=on`：`render-layer.ts` 把 `garden` 一行的 `domain` 填成网站的主机名，主机每收下一个名字就记下句柄、在 `/.well-known/zu-did` 答这个人的 DID；`deploy.sh` 把 `handles.conf` 装成 nginx 的 `pol-handles`：`<名字>.zuchiangmai.com` 只答 `zu-did`，别的路径转到 `https://zuchiangmai.com/@<名字>`，页面和钥匙始终只在一个源下。
4. **本人的 DID 文档**：建这个身份、留着恢复密钥的那台设备，看到城给的句柄，就在目录里签一条更新，把 `zu://<名字>.zuchiangmai.com` 放在 `alsoKnownAs` 第一位（`packages/client/ui-identity` 的 `handle.ts`）；改了名字再签一次，别的城的句柄留在后面。没有恢复密钥的设备签不了，等那台设备下次打开。

前三样是运营者的事，先做 1、2，确认 `https://test.zuchiangmai.com/.well-known/zu-did` 能到这台机器（答 404 就对了），再打开 3。没有打开时，页面上写名字在本站的地址（`zuchiangmai.com/@logan`），密码管理器那一条照样是「名字 · DID」。

