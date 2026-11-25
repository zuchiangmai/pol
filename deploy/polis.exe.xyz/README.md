# polis.exe.xyz

pol 的公开预览：设备页面和主机，同在 https://polis.exe.xyz 一个源下；did:zu 目录和城的索引是测试环境的 https://devplc.zuzalu.ink（`deploy/devplc.zuzalu.ink/`）。机器在 exe.dev，名字 `polis`（exe.dev 的机器名至少 5 个字符，`pol` 建不了）。标签 `zuzalu`，另加 `seas4`：本机的 SSH 钥匙只认 `seas4`。

## 现在是哪一版

https://polis.exe.xyz/version.json ：

```json
{"commit": "<完整的提交 SHA，40 位>", "builtAt": "<构建时间，ISO 8601，UTC>", "dirty": false}
```

页面每次构建都写这一份（`apps/web/vite.config.ts`，形状在 `scripts/version.ts`），所以它说的是页面是哪个提交构建的。`dirty` 是 `true`，说明构建时已跟踪的文件有没提交的改动（和 `deploy.sh` 拒绝上线的是同一条：`git status --porcelain --untracked-files=no`），页面不完全是那个提交的。不在 git 检出里构建不出页面，构建一开始就停。

它不进 `precache.json`，service worker 也不拿留着的那份回答，每次都问网络。

核对线上是不是某个提交（只读）：

```bash
node scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <完整的 SHA>
```

对上了就过，并打印构建时间；提交不一样、没有这份文件（404，或者回的是首页）、或者 `--commit` 给的不是 40 位的 SHA，都以非零退出并说明原因。带 `--headers` 时一并核对它是「每次问」。不带 `--commit` 就不问这份文件，和以前一样。

## 上线

```bash
deploy/polis.exe.xyz/deploy.sh
```

只送已提交的 HEAD，工作区有没提交的改动就不做。它是两半拼起来的，中间是送过去这一步；两半各只有一份实现，手动上线和流水线用的是同一份：

| 哪一半 | 在哪里跑 | 做什么 |
|---|---|---|
| 构建 `build.sh <输出目录>` | 有代码的地方：笔记本，或 CI | 把 HEAD 做成一份发布：那次提交的树（`git archive`）加上构建好的页面 `site/`，打成 `<输出目录>/pol-<完整提交 SHA>.tar.gz`，最后一行打印它的路径。不连预览机器 |
| 送 | 谁上线谁做 | 把这个包解进机器上的 `/srv/pol-releases/.incoming/<完整提交 SHA>/`。`deploy.sh` 经 SSH 做 |
| 安装 `install.sh deploy <解开的目录>` | 预览机器上，用这份发布里自带的那份脚本 | 装这份发布自己的运行依赖，切过去，重启服务。不需要笔记本上的任何东西 |

`install.sh` 的三个动作：

| 命令 | 做什么 |
|---|---|
| `install.sh install <解开的目录>` | 机器上没有钉死版本的 Node、nginx、iroh 中继就先装；在目录里跑 `npm ci --omit=dev`（照这次提交自己的 `package-lock.json`）；装完用一次改名把它挪成 `/srv/pol-releases/<完整提交 SHA>`。这个 SHA 已经装过的，原样留着，不重装 |
| `install.sh activate <发布>` | 让这一份成为在跑的：`/srv/pol` 指向它，nginx 和 systemd 换成**这一份自己的** `nginx.conf`、`pol.service`、`pol-iroh-relay.service`，重启主机和中继，问一次中继的 `_access`。`<发布>` 是 `/srv/pol-releases` 里的目录或它的名字 |
| `install.sh deploy <解开的目录>` | 先 `install` 再 `activate` |

切换的时候（`activate`），在跑的那一份自己构建的文件（照它的 `precache.json`，只往回一份）会放进新一份的 `site/assets/`：切换前打开的页面还会要它那一版的脚本。

### 机器上的目录

| 路径 | 是什么 |
|---|---|
| `/srv/pol-releases/<名字>/` | 一份装完的发布。名字是完整的提交 SHA；2026-11-25 以前上线的是短 SHA，照样算 |
| `/srv/pol-releases/.incoming/<SHA>/` | 送到了、还没装完的。永远不会被切过去；装到一半停下留在这里的，下一次 `install` 清掉 |
| `/srv/pol` | 软链，指向在跑的那一份 |
| `/srv/pol-previous` | 软链，指向上一次切换以前在跑的那一份 |
| `/srv/pol-data` | 城的数据，跨版本保留。构建、安装、切换都不读也不写它 |

一个目录算不算一份发布，只看它在不在 `/srv/pol-releases` 里：`install` 装完依赖才用一次改名把它放进去，所以装到一半断了不会留下能被切过去的东西。

### 回到以前的一份

在机器上，用现在这份的脚本切回去；nginx 和 systemd 的文件跟着换回那一份的，不重装任何东西：

```bash
bash /srv/pol/deploy/polis.exe.xyz/install.sh activate /srv/pol-previous   # 上一份
bash /srv/pol/deploy/polis.exe.xyz/install.sh activate <名字>             # /srv/pol-releases 里的任意一份
```

对在跑的那一份再 `activate` 一次不改变什么：还是这一份在跑，`/srv/pol-previous` 不变，文件一样，服务再重启一次。切回去以后，被换下的那一份成为 `/srv/pol-previous`。脚本和发布是两回事：脚本只动传给它的那个目录，所以 2026-11-25 以前的发布（里面没有 `install.sh`）也能这样切回去。

### 要 root 的命令

`install.sh` 不假定由哪个账号跑。要 root 的都经 `sudo`，全部列在脚本里的一张表上，每条的参数都是固定的，不随发布变；`install.sh privileged` 把它们打印出来，给跑安装的账号配 sudoers 用的就是这张表。前一段每次切换都跑，后一段只在机器上缺 Node、nginx 或中继时跑。

跑安装的账号要能写 `/srv/pol-releases`，它装出来的文件要能被 nginx 和主机的账号（`exedev`）读到（umask 022）。新机器上 `/srv/pol-releases` 由 `deploy.sh` 建好；`/srv/pol-data` 要先手工建一次：`sudo mkdir -p /srv/pol-data && sudo chown exedev:exedev /srv/pol-data`。

### 不碰机器的验证

- `scripts/preview-deploy.test.ts`（`npm run verify` 里跑）：两半对着一个临时目录真跑，`sudo`、`systemctl`、`nginx`、`curl` 由 `scripts/preview-machine/` 顶替。安装、切换、连切两次、切回旧的一份、装到一半断掉、短 SHA 的旧发布、数据目录不被读，都在这里。
- `scripts/rehearse-preview-deploy.sh`（只在本机跑）：真的构建、真的 `npm ci --omit=dev`，再从装好的那一份起一个主机。

## 重置成演练的起点

```bash
deploy/polis.exe.xyz/reset.sh
```

把预览放回升级演练的起点，代码是 `main` 上最新的一份：城刚建好，V0.2 的数据导入完，还没有人迁移。它先核对 HEAD 就是 `origin/main`，停主机，把 `/srv/pol-data` 改名成 `/srv/pol-data.reset-<时间>`（只留最新的一份；`/srv/pol-data` 里还没有 `city.json`，说明上一次已经把城的数据挪开、没跑到建城就停了，这次就不挪、不删，留着上一次挪开的那份），再跑 `deploy.sh`；主机在空目录上启动，新建城，导入 `/srv/pol-upgrade` 里的 V0.2 数据，最后打印导入报告，有失败就以非零退出。

`/srv/pol-upgrade`（V0.2 的数据和名册）和演练用的那一层（`pol.service.d/rehearsal.conf`）不动。每次重置，城是新的 did:zu。

测试目录 devplc.zuzalu.ink 一起清空（先备份到那台机器的 `/srv/plc-backups`），所以目录里只有这一轮的城。测试目录是几个测试站共用的：清空以后 polis2.exe.xyz、dev.zuchiangmai.com 的城和身份也没了，要各自重置。加 `--keep-directory` 就不动目录；那样城的索引里会留着前几轮的城。

浏览器里上一轮留下的身份不归脚本管：重置以后，在浏览器里清掉 polis.exe.xyz 的网站数据，或者开无痕窗口。

## 文件怎么送

| 路径 | 缺了 | 缓存 |
|---|---|---|
| `/assets/` | 404，不回首页 | 一年，`immutable`（文件名带哈希） |
| `/market/` | 404 | 每次问 |
| `/sw.js`、`/precache.json` | | 每次问 |
| `/version.json` | 404，不回首页 | 每次问 |
| 其余（首页、`/@名字` 这类页面） | 回首页 | 每次问 |

脚本、样式、JSON 和主机回答查询的 CBOR（`application/cbor`，`zu-recs` 的记录）用 gzip 压；按 CID 取的文件和 `zu-diff` 的回答（`application/octet-stream`）不压。

## 机器上是什么

| 路径 | 由谁答 |
|---|---|
| `/` | nginx 送设备页面（`apps/web` 构建出的 `site/`） |
| `/.well-known/` | 主机：`pol --profile dev --patch deploy/polis.exe.xyz/layer.json`，systemd 单元 `pol` |
| `/.well-known/pol-near` | 主机的在地传输（`near` 一行）。nginx 把 exe.dev 代理给的 `X-Forwarded-For` 原样转过去：主机凭它的最后一段认设备在哪个网络。`/.well-known/pol-near/_access` 对外是 404，只有本机的中继直接问主机 |
| `/relay`、`/ping` | 在地传输的 iroh 中继：systemd 单元 `pol-iroh-relay`，听 `127.0.0.1:3340`，配置是现在这一份的 `iroh-relay.toml`，每来一个端点先问主机的 `_access` |
| `/directory/…` | 308 到 `https://devplc.zuzalu.ink/…`：2026-11-20 以前构建的页面还问这里，登记的身份照样进测试目录 |

## iroh 中继

`install.sh` 每次都做：`/usr/local/bin/iroh-relay` 不是 1.3.0（设备上 iroh 的版本）就从 GitHub 下载 n0-computer/iroh 的 v1.3.0，按钉死的 SHA-256 核对，对不上就停，不装；每次切换（`activate`）装好单元 `pol-iroh-relay.service`，启用、重启；最后问一次 `_access`，对一个随机的端点应当答 `false`。

## 限制

- 2026-11-20 起主机和页面都用测试目录 https://devplc.zuzalu.ink，开发目录 `devdir` 和城的索引这一行关了。原来的目录里的每条操作（`/srv/pol-data/directory.jsonl`，留着没删）那天照原样送进了测试目录，身份都还在。正式目录（plc.zuzalu.ink）不用在这里。
- `layer.json` 关了主机的 dev：不收 did:web:localhost，也没有 .localhost 句柄。
- 主机运营一座城（`cities`）：钥匙在 `/srv/pol-data/city.json`，第一次启动时生成，跨版本保留。准入是 `open`：申请加入就准入，只为预览，正式的城不这样开；这是城的名片上入城方式的初始值，之后协调者在大使馆的「入城」里改。城名 `zutest` 和城任命的第一位协调者写在 `layer.json` 的 `name`、`appoint` 里（zumind 0141）；`appoint` 只任命，从名单里拿掉不会卸任。`name` 只给还没有名字的城起名；城有了名字以后，改名、简介和标志由协调者在大使馆的「城的资料」里改（`pol/card`，城再签一条 `pol/city`）。
