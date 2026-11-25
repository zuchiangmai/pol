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
| 安装 `install.sh deploy <解开的目录>` | 预览机器上，用这份发布里自带的那份脚本 | 装这份发布自己的运行依赖，切过去，重启服务，从公网地址查它；查不过就切回原来那一份（见「切换后的检查和回滚」）。不需要笔记本上的任何东西 |

`install.sh` 的四个动作：

| 命令 | 做什么 |
|---|---|
| `install.sh install <解开的目录>` | 机器上没有钉死版本的 Node、nginx、iroh 中继就先装；看磁盘剩的够不够（见「磁盘和留几份」），不够就停；在目录里跑 `npm ci --omit=dev`（照这次提交自己的 `package-lock.json`）；装完用一次改名把它挪成 `/srv/pol-releases/<完整提交 SHA>`。这个 SHA 已经装过的，原样留着，不重装 |
| `install.sh activate <发布>` | 让这一份成为在跑的：`/srv/pol` 指向它，nginx 和 systemd 换成**这一份自己的** `nginx.conf`、`pol.service`、`pol-iroh-relay.service`，重启主机和中继，问一次中继的 `_access`。`<发布>` 是 `/srv/pol-releases` 里的目录或它的名字 |
| `install.sh switch <发布>` | `activate`，然后查站点；查不过就 `activate` 切换前在跑的那一份，同样查一遍。不装任何东西，所以切到机器上留着的一份只要几秒 |
| `install.sh deploy <解开的目录>` | 先 `install` 再 `switch`；新的一份在跑而且查过了，再删掉留够五份以外的旧发布 |

切换的时候（`activate`），在跑的那一份自己构建的文件（照它的 `precache.json`，只往回一份）会放进新一份的 `site/assets/`：切换前打开的页面还会要它那一版的脚本。

### 切换后的检查和回滚

`switch` 和 `deploy` 在切过去以后（`scripts/preview-rollback.ts`）：

1. 等主机：`https://polis.exe.xyz/.well-known/zu-svc` 答 200，最多等一分钟；
2. 读 `https://polis.exe.xyz/version.json`，里面的 `commit` 要等于这份发布的名字（完整提交 SHA）；
3. 只读地跑发布冒烟检查，带缓存头：`scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <SHA>`。

`activate` 自己没跑完（nginx 不认这份的文件、服务没重启成）也算没查过。没查过就切回切换前在跑的那一份，对它做同样的三步，然后不管它查没查过都以非零退出。只有新的一份在跑而且查过了才退出 0。

2026-11-25 以前的发布名字是短 SHA，页面里没有 `version.json`，没有可比的提交：切回这样一份时，第 2 步要的是站点**没有**版本文件（404，或者旧的 nginx 用页面回答），冒烟检查不带 `--commit`，其余一样。

倒数第二行说预览最后是哪种状态，同样的内容留在 `/srv/pol-releases/.last-deploy.json`（`scripts/preview-rollback.ts` 的 `Result`），给流水线写运行摘要用：

| `state` | 预览最后 | 退出 |
|---|---|---|
| `live` | 新的一份在跑，查过了 | 0 |
| `rolled-back` | 新的一份没查过；原来那一份又在跑，查过了 | 1 |
| `rolled-back-unhealthy` | 新的一份没查过；原来那一份又在跑，也没查过，要人来看 | 1 |
| `no-way-back` | 新的一份没查过，还在跑：没有之前的一份可回（机器上第一份），或者切回去没切成 | 1 |
| `unchanged` | `activate` 在切换以前就停了，原来那一份还在跑 | 1 |

其余字段：`deployed`、`replaced`、`live` 各是 `{name, commit}`（要上线的、切换前在跑的、现在在跑的；没有就是 `null`，旧发布的 `commit` 是 `null`），`check` 和 `rollback.check` 是 `{ok, failed, problem}`（`failed` 是没过的那一步：`activation`、`host`、`version`、`smoke`），`rolledBack`、`rollback.to`、`at`（UTC）。`switch` 或 `deploy` 一开始就删掉上一次的文件：跑完没有这个文件，就是在切换以前停了，预览没动。

检查只用 Node 和仓库里的 `scripts/`，不要依赖：冒烟检查的只读部分不加载 `@pol/zu`。所以 `switch` 可以从任何一份 main 的检出跑，包括没 `npm ci` 过的。

### CI 做出来的发布

推到 `main` 的每个提交，`Verify`（`.github/workflows/ci.yml`）通过以后，在同一台 GitHub 托管的 runner 上接着跑 `build.sh`，用的是前面 `npm ci` 装好的依赖，再把做出来的包传成这次运行的一个 artifact：

| | |
|---|---|
| 名字 | `pol-release-<完整提交 SHA>` |
| 里面 | 一个文件：`pol-<完整提交 SHA>.tar.gz`，就是 `build.sh` 的那个包，和手工上线送过去的是同一种 |
| 留多久 | 一天。CI 自己不删它 |
| 哪些运行有 | 只有推到 `main`、而且 `Verify` 通过的运行。PR 的运行不构建也不上传，`Verify` 没过的也没有 |

要某个提交的发布，就到那个提交的 CI 运行里按名字取。由 `workflow_run` 触发的 workflow 里，那次运行是 `github.event.workflow_run.id`，提交是 `github.event.workflow_run.head_sha`；PR 的 CI 运行跑完也会触发它，所以要看 `github.event.workflow_run.event` 是 `push`（PR 的分支也可以叫 `main`，只看分支名不够）。不知道是哪次运行时，按名字问整个仓库：`GET /repos/<owner>/<repo>/actions/artifacts?name=pol-release-<完整提交 SHA>`，回答里带着那次运行的编号。从别的运行取 artifact 要带 token，权限是 `actions: read`。`actions/download-artifact` 取下来就是那个 `.tar.gz`（经 REST 直接下载拿到的是包着它的 zip），照上面「送」那一行解进 `.incoming/<完整提交 SHA>/`。同一次运行重跑，同名的 artifact 被新的换掉，编号会变，名字不变。

`main` 上的运行各占一个并发组：后面的提交不取消它，它也不等别的运行。同一个 PR 的运行还是新的取消旧的。这一节说的这些由 `scripts/ci-workflow.test.ts` 卡住（`npm run verify` 里跑）。

### 机器上的目录

| 路径 | 是什么 |
|---|---|
| `/srv/pol-releases/<名字>/` | 一份装完的发布。名字是完整的提交 SHA；2026-11-25 以前上线的是短 SHA，照样算 |
| `/srv/pol-releases/.incoming/<SHA>/` | 送到了、还没装完的。永远不会被切过去；装到一半停下留在这里的，下一次 `install` 清掉 |
| `/srv/pol-releases/.made-live.json` | 每一份最近一次被切过去的时间，留哪五份按它排 |
| `/srv/pol-releases/.removed/` | 正在删的一份旧发布。删到一半停下留在这里的，下一次 `deploy` 清掉 |
| `/srv/pol-releases/.incoming/.removed/` | 正在删的、另一个账号装到一半留下的东西。同上 |
| `/srv/pol` | 软链，指向在跑的那一份 |
| `/srv/pol-previous` | 软链，指向上一次切换以前在跑的那一份 |
| `/srv/pol-releases/.last-deploy.json` | 上一次 `switch` 或 `deploy` 的结果，见上 |
| `/srv/pol-data` | 城的数据，跨版本保留。构建、安装、切换都不读也不写它 |

一个目录算不算一份发布，只看它在不在 `/srv/pol-releases` 里：`install` 装完依赖才用一次改名把它放进去，所以装到一半断了不会留下能被切过去的东西。

### 回到以前的一份

在机器上，用现在这份的脚本切回去；nginx 和 systemd 的文件跟着换回那一份的，不重装任何东西，切完照上面查一遍，查不过再切回来：

```bash
bash /srv/pol/deploy/polis.exe.xyz/install.sh switch /srv/pol-previous   # 上一份
bash /srv/pol/deploy/polis.exe.xyz/install.sh switch <名字>             # /srv/pol-releases 里的任意一份
```

`activate` 只切不查，也不留结果；`switch` 就是 `activate` 加上检查和回滚。

对在跑的那一份再 `activate` 一次不改变什么：还是这一份在跑，`/srv/pol-previous` 不变，文件一样，服务再重启一次。切回去以后，被换下的那一份成为 `/srv/pol-previous`。脚本和发布是两回事：脚本只动传给它的那个目录，所以 2026-11-25 以前的发布（里面没有 `install.sh`）也能这样切回去。

### 磁盘和留几份

两件事都由 `scripts/preview-releases.ts` 决定，`install.sh` 只照它说的做；数字改在那个文件里（`ROOM`、`KEEP`），测试在旁边的 `scripts/preview-releases.test.ts`。

**磁盘。** `install`（所以 `deploy` 也是）在装任何东西以前看 `/srv/pol-releases` 所在的盘还剩多少（`df -Pk`），少于 **1 GiB**，或者读不懂 `df` 的回答，就停，以非零退出：

```text
install: too little room on the disk of /srv/pol-releases (412 MB free, 1024 MB needed); nothing installed, nothing switched
```

什么都没装，在跑的还是原来那一份，送过来的那个目录也删掉，不留在快满的盘上。装一份发布用不到一半（运行依赖 136 MB，加上 npm 自己留的缓存），其余是留给主机和每天的备份写的，它们在同一块盘上。这条经常拦住上线的话，该加大机器的盘，不是少留几份。`activate` 不看磁盘：切回去不装任何东西，盘快满的时候也要能回去。

**留五份。** `deploy` 在新的一份切过去、查过以后，把五份以外的删掉；装到一半停了、没切成、或者回滚了的那一次什么都不删。单独的 `activate` 或 `switch`（切回去）也不删。

- 按「最近一次被切过去的时间」从新到旧数五份，不是按装上的时间：切回去过的一份，从切回去那天算，不当旧的删。
- 在跑的那一份和 `/srv/pol-previous` 指的那一份不管多旧都留着，算在五份里面。
- 没有记过切换时间的（2026-11-25 以前的短 SHA 发布、只 `install` 没 `activate` 过的），按目录的修改时间算，也就是装上的时间。
- `.incoming` 里没装完的不算一份，下一次 `install` 删掉；是另一个账号留下的，就在 `.incoming` 里改名成 `.removed`，再用下面那一条删。
- 一份发布可能是另一个账号装的（手动上线的账号和流水线的账号不是同一个），跑安装的账号删不掉它，但能在 `/srv/pol-releases` 里给它改名：先改名成 `.removed`（从这一刻起它就不算一份了），再用表里固定的那一条 `sudo rm -rf /srv/pol-releases/.removed /srv/pol-releases/.incoming/.removed` 删。
- 删不掉的时候 `deploy` 以非零退出，最后一行写明新的一份已经在跑、旧的没删掉：

  ```text
  install: /srv/pol-releases/<SHA> is live, but the old releases could not be removed
  ```

### 要 root 的命令

`install.sh` 不假定由哪个账号跑。要 root 的都经 `sudo`，全部列在脚本里的一张表上，每条的参数都是固定的，不随发布变；`install.sh privileged` 把它们打印出来，给跑安装的账号配 sudoers 用的就是这张表。前一段每次切换都跑；接着的一条 `rm -rf /srv/pol-releases/.removed /srv/pol-releases/.incoming/.removed` 每次 `deploy` 都跑，删旧发布和别的账号装到一半留下的东西用；后一段只在机器上缺 Node、nginx 或中继时跑。

跑安装的账号要能写 `/srv/pol-releases`，它装出来的文件要能被 nginx 和主机的账号（`exedev`）读到（umask 022）。新机器上 `/srv/pol-releases` 由 `deploy.sh` 建好；`/srv/pol-data` 要先手工建一次：`sudo mkdir -p /srv/pol-data && sudo chown exedev:exedev /srv/pol-data`。

### 不碰机器的验证

- `scripts/preview-deploy.test.ts`（`npm run verify` 里跑）：两半对着一个临时目录真跑，`sudo`、`systemctl`、`nginx`、`curl` 由 `scripts/preview-machine/` 顶替。安装、切换、连切两次、切回旧的一份、装到一半断掉、短 SHA 的旧发布、数据目录不被读，都在这里；还有磁盘不够时停在切换以前、留五份、切回去过的不当旧的删、别的账号装的也删得掉。
- `scripts/preview-releases.test.ts`（同上）：删哪几份、磁盘够不够这两个决定本身，拿写死的例子喂。
- `scripts/preview-rollback.test.ts`（`npm run verify` 里跑）：选哪一份回滚、旧发布怎么查、各种结局的纯函数测试；再对着临时目录和一个顶替的站点（`scripts/preview-machine/site.ts`）真跑 `install.sh`：新的一份上线、版本不对回滚、冒烟不过回滚、回滚后还是不健康、没有可回的、切到短 SHA 的旧发布、`activate` 切换后停下、从没有依赖的检出跑。
- `scripts/rehearse-preview-deploy.sh`（只在本机跑）：真的构建、真的 `npm ci --omit=dev`，从装好的那一份起一个真的主机和目录，前面放顶替的站点，`switch` 上线并查过；磁盘看的是本机真的 `df`，再装一次磁盘不够和旧发布多于五份的情形；最后把同一个包当成另一个提交装上，版本对不上，切过去、查出来、切回来。

## 重置成演练的起点

```bash
deploy/polis.exe.xyz/reset.sh
```

把预览放回升级演练的起点，代码是 `main` 上最新的一份：城刚建好，V0.2 的数据导入完，还没有人迁移。它先核对 HEAD 就是 `origin/main`，停主机，把 `/srv/pol-data` 改名成 `/srv/pol-data.reset-<时间>`（只留最新的一份；`/srv/pol-data` 里还没有 `city.json`，说明上一次已经把城的数据挪开、没跑到建城就停了，这次就不挪、不删，留着上一次挪开的那份），再跑 `deploy.sh`；主机在空目录上启动，新建城，导入 `/srv/pol-upgrade` 里的 V0.2 数据，最后打印导入报告，有失败就以非零退出。

`/srv/pol-upgrade`（V0.2 的数据和名册）和演练用的那一层（`pol.service.d/rehearsal.conf`）不动。每次重置，城是新的 did:zu。

测试目录 devplc.zuzalu.ink 一起清空（先备份到那台机器的 `/srv/plc-backups`），所以目录里只有这一轮的城。测试目录是几个测试站共用的：清空以后 polis2.exe.xyz、dev.zuchiangmai.com 的城和身份也没了，要各自重置。加 `--keep-directory` 就不动目录；那样城的索引里会留着前几轮的城。

浏览器里上一轮留下的身份不归脚本管：重置以后，在浏览器里清掉 polis.exe.xyz 的网站数据，或者开无痕窗口。

这个脚本只由人手工跑。环境里有 `CI` 或 `GITHUB_ACTIONS`（GitHub Actions 的每个任务里都有，自建的 runner 上也一样），它第一步就退出（`not-under-ci.sh`）；任何 workflow 都不提它。这两条由 `scripts/reset-guard.test.ts` 卡住。

## 数据备份

机器自己每天备份一次 `/srv/pol-data`，放在同一台机器的 `/srv/pol-backups`，留最近七份。systemd 的定时器 `pol-backup.timer` 每天 20:30 UTC（清迈 03:30）启动 `pol-backup.service`，不经过 GitHub；到点时机器关着，开机后补跑。单元以 `exedev` 跑当前这一份里的 `scripts/data-backup.ts`，文件开头写着它怎么取每一种文件。

每一份是一个目录 `/srv/pol-backups/<UTC 时间>/`（如 `20261125T203000Z`）：`data/` 是副本，`MANIFEST.sha256` 是副本里每个文件的 SHA-256，`sha256sum -c` 认的格式。

- SQLite 文件（每人一个 `actors/…/store.sqlite`，还有 `catalog.sqlite`、`handles.sqlite`、`garden.sqlite`）主机一直开着，最近写的可能还在旁边的 `-wal` 里。它们用 SQLite 的在线备份取某一刻的完整状态，取到的副本要过 `pragma integrity_check`；`-wal`、`-shm` 不拷。
- 其余文件（`blobs/` 里按 CID 存的文件、`city.json` 这类 JSON）直接拷，拷的时候文件变了就重拷。`blobs/tmp/` 里还没传完的不拷。
- 没变的文件不再存一遍：新的一份里是指向上一份那个文件的硬链接。七份占的地方约等于一份完整的副本加上每天变了的部分。副本里的文件只读。
- 开始前先看磁盘：放不下这次要拷的量再加一成，就不做，记成失败。
- 做成了新的一份才删最老的；失败的一次什么都不删。
- 每一份的目录只有 `exedev` 能进（里面有城的钥匙 `city.json`）；`last.json` 谁都能读。

### 备份里没有什么

只有这台机器的 `/srv/pol-data`。身份和城的 did:zu 操作在测试目录 devplc.zuzalu.ink 里，那是另一台机器，几个测试站共用，不在备份里：`reset.sh` 清空测试目录以后，从备份恢复出来的城和身份在目录里就查不到了。浏览器里的身份和钥匙也不在备份里。备份和数据在同一块盘上，盘坏了两样一起没；这一期不做机器以外的备份。

### 最近一次备份的时间和结果

```bash
cat /srv/pol-backups/last.json
```

```json
{
  "at": "2026-11-25T20:30:07.412Z",
  "ok": true,
  "error": null,
  "snapshot": "20261125T203000Z",
  "snapshotAt": "2026-11-25T20:30:00.000Z",
  "kept": 7
}
```

| 字段 | 意思 |
|---|---|
| `at` | 最近一次运行结束的时间（UTC），成功失败都写 |
| `ok` | 这一次有没有做成一份 |
| `error` | 没做成的原因；做成了是 `null` |
| `snapshot`、`snapshotAt` | 运行之后最新的完整的一份：目录名，和它开始的时间；一份都没有时是 `null` |
| `kept` | 现在留着几份 |

每次运行结束都重写这个文件（先写在旁边再改名，读的人看不到半个）。失败的一次：`ok` 是 `false`，`error` 写着原因，`snapshot` 还是上一次做成的那份，单元是 failed（`systemctl --failed` 里看得到），日志在 `journalctl -u pol-backup.service`。

单元根本没跑起来的时候 `last.json` 不会变，比如回滚到了加进备份以前的版本，`/srv/pol/scripts/data-backup.ts` 不在：这时看 `snapshotAt` 是不是早于一天前，再看 `systemctl status pol-backup.service`。

### 装上定时器（由人在机器上做一次）

上线脚本不装也不重启这两个单元。当前上线的这一份里要已经有 `scripts/data-backup.ts`。

```bash
ssh polis.exe.xyz
test -f /srv/pol/scripts/data-backup.ts && test -f /srv/pol/deploy/polis.exe.xyz/pol-backup.timer
sudo install -d -o exedev -g exedev -m 0755 /srv/pol-backups
sudo cp /srv/pol/deploy/polis.exe.xyz/pol-backup.service /srv/pol/deploy/polis.exe.xyz/pol-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pol-backup.timer
sudo systemctl start pol-backup.service        # 现在就做第一份：全部拷一遍，约 1.8 GB
cat /srv/pol-backups/last.json                 # "ok": true
systemctl list-timers pol-backup.timer --no-pager
```

以后改了这两个单元文件，再 `cp` 一次并 `sudo systemctl daemon-reload`。脚本本身随每次上线更新，不用另装。

### 从备份恢复

恢复的是数据，代码不动。恢复以后，那一份备份之后主机收到的记录和文件就不在主机上了。

```bash
ssh polis.exe.xyz
cd /srv/pol
ls /srv/pol-backups                                   # 选一份
snapshot=/srv/pol-backups/<UTC 时间>
node scripts/data-backup.ts verify "$snapshot"        # 这一份和它的清单对得上
sudo systemctl stop pol.service
sudo mv /srv/pol-data "/srv/pol-data.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"   # 现在的数据挪开，不删
sudo install -d -o exedev -g exedev /srv/pol-data
node scripts/data-backup.ts restore "$snapshot" /srv/pol-data
sudo systemctl start pol.service
curl -fsS -o /dev/null -w 'zu-svc %{http_code}\n' https://polis.exe.xyz/.well-known/zu-svc
curl -fsS https://polis.exe.xyz/.well-known/pol-city  # 还是原来那座城的 did:zu
```

`restore` 只往空目录里放：先核对这一份，拷过去，再按清单核对一遍，文件恢复成属主可写。它不停主机，也不碰正在用的 `/srv/pol-data`，所以上面先停主机、把旧数据挪开。备份是在主机开着的时候取的，`catalog.sqlite` 标着没有正常关闭，主机启动时会从每个人的库把它重建一遍，第一次启动因此慢一些。

挪开的 `/srv/pol-data.before-restore-<时间>` 占一份数据的地方（约 1.8 GB），确认恢复好了以后自己删。只想确认某一份能用、不动线上的数据：`node scripts/data-backup.ts restore "$snapshot" <一个空目录>`，看完删掉那个目录。

在自己的机器上演练：`scripts/rehearse-release.sh` 的第 6b 步在一个开着的主机的数据目录上做两份备份，和源核对，恢复到空目录，再在恢复出来的目录上起一个主机跑检查。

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
