# polis.exe.xyz

pol 的公开预览：设备页面和主机，同在 https://polis.exe.xyz 一个源下；did:zu 目录和城的索引是测试环境的 https://devplc.zuzalu.ink（`deploy/devplc.zuzalu.ink/`）。机器在 exe.dev，名字 `polis`（exe.dev 的机器名至少 5 个字符，`pol` 建不了）。标签 `zuzalu`，另加 `seas4`：本机的 SSH 钥匙只认 `seas4`。

## 一览

合进 `main` 的提交，`Verify` 通过以后自己上到预览，不用人动：CI 构建一份发布，机器上的 runner 装上、切过去、从公网地址查一遍；查不过就切回原来那一份，运行变红，GitHub 发失败邮件。生产（zuchiangmai.com）不在这台机器上，流水线碰不到它，照旧由人手动发布（`deploy/zuchiangmai.com/`）。

| 要知道或要做的 | 看哪一节 |
|---|---|
| 现在跑的是哪个提交 | 「现在是哪一版」 |
| 合进 `main` 以后发生什么，一次运行做了什么，运行摘要怎么读 | 「流水线」 |
| 回到以前的一份 | 从 Actions 页：「流水线」；在机器上：「回到以前的一份」 |
| 不经流水线，从笔记本手动上线（流水线关着、runner 不在时） | 「上线」 |
| 上线任务跑在哪，runner 怎么装、怎么重新登记 | 「流水线的 runner」 |
| 测试数据的备份和恢复 | 「数据备份」 |
| 把预览放回升级演练的起点（只由人跑） | 「重置成演练的起点」 |
| 自动上线开始以前由人做一次的事，合并以后的验收，验收不过怎么关掉 | [RUNBOOK.md](RUNBOOK.md) |

已知的缺口，各自写在碰上时会去看的那一节：

- 几个提交挨着合进时，排队的次序是各自 CI 跑完的次序，不是提交的次序，有时一个提交要等下一次合并或手动上线才上；预览不会往回走（「流水线」）。
- 能让任务跑在这台机器的 runner 上的人，就能拿到这台机器的 root（「sudo 权限」）。
- 回滚换回的是代码，不是数据（「回到以前的一份」）。
- 切回加进备份以前的发布，每天的备份就停了，`last.json` 却还留着 `"ok": true`（「最近一次备份的时间和结果」）。
- 机器重建以后，`/srv/pol-data` 和备份的定时器要人先弄好，上线脚本不建它们（「重新登记」）。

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

平常不用跑这一节的脚本：合进 `main` 的提交由流水线上线（见「流水线」）。下面是从笔记本手动上线，流水线关着、runner 不在的时候用。它和流水线用的是同样的 `build.sh` 和 `install.sh`，没有另一套实现；只是跑的 `install.sh` 不是同一份：手动上线跑发布自带的那份，流水线跑 runner 检出的 `main` 上的那份（下表「安装」一行）。

```bash
deploy/polis.exe.xyz/deploy.sh
```

只送已提交的 HEAD，工作区有没提交的改动就不做。它是两半拼起来的，中间是送过去这一步；两半各只有一份实现，手动上线和流水线都用它；`install.sh` 从哪一份跑，两边不同，见表里「安装」一行：

| 哪一半 | 在哪里跑 | 做什么 |
|---|---|---|
| 构建 `build.sh <输出目录>` | 有代码的地方：笔记本，或 CI | 把 HEAD 做成一份发布：那次提交的树（`git archive`）加上构建好的页面 `site/`，打成 `<输出目录>/pol-<完整提交 SHA>.tar.gz`，最后一行打印它的路径。不连预览机器 |
| 送 | 谁上线谁做 | 把这个包解进机器上的 `/srv/pol-releases/.incoming/<完整提交 SHA>/`。`deploy.sh` 经 SSH 把包和 `ship.sh` 一起送过去，由 `ship.sh` 在机器上解开、再跑下一行；流水线里是机器上的 runner 自己取下 CI 的包、自己解开（`job.sh`，见「流水线」） |
| 安装 `install.sh deploy <解开的目录>` | 预览机器上。手动上线用这份发布里自带的那份脚本，流水线用 runner 检出的 `main` 上的那份 | 装这份发布自己的运行依赖，切过去，重启服务，从公网地址查它；查不过就切回原来那一份（见「切换后的检查和回滚」）。不需要笔记本上的任何东西 |

机器上的送和装，`ship.sh` 以拥有 `/srv/pol-releases` 的那个账号做，输出的第一行 `== shipped and installed as <账号>, …` 说是哪个、为什么：

- 向导（「流水线的 runner」）把发布交给 `pol-deploy` 以前：机器上没有 `pol-deploy`，或者有了但 `/srv/pol-releases` 还不是它的，就以 SSH 账号（`exedev`）做，和有 runner 以前一模一样；
- 交了以后：以 `pol-deploy` 做（`sudo -u pol-deploy -H`），和流水线的 runner 是同一个账号；
- 机器上还没有 `/srv/pol-releases`：有 `pol-deploy` 就建成它的，没有就建成 SSH 账号的。

所以手动上线在向导前后都能用，向导什么时候跑都行。哪一边都只有一个账号在装、在切：交出去以前全是 `exedev` 的、只有它写，交出去以后全是 `pol-deploy` 的、只有它写。唯一的要求是向导改属主的那一步跑的时候没有部署在跑（向导会查）。

`install.sh` 的四个动作：

| 命令 | 做什么 |
|---|---|
| `install.sh install <解开的目录>` | 机器上没有钉死版本的 Node、nginx、iroh 中继就先装；看磁盘剩的够不够（见「磁盘和留几份」），不够就停；在目录里跑 `npm ci --omit=dev`（照这次提交自己的 `package-lock.json`）；装完用一次改名把它挪成 `/srv/pol-releases/<完整提交 SHA>`。这个 SHA 已经装过的，原样留着，不重装 |
| `install.sh activate <发布>` | 让这一份成为在跑的：`/srv/pol` 指向它，nginx 和 systemd 换成**这一份自己的** `nginx.conf`、`pol.service`、`pol-iroh-relay.service`，重启主机和中继，问一次中继的 `_access`。`<发布>` 是 `/srv/pol-releases` 里的目录或它的名字 |
| `install.sh switch <发布>` | `activate`，然后查站点；查不过就 `activate` 切换前在跑的那一份，同样查一遍。不装任何东西，所以切到机器上留着的一份只要几秒 |
| `install.sh deploy <解开的目录>` | 先 `install` 再 `switch`；新的一份在跑而且查过了，再删掉留够五份以外的旧发布 |
| `install.sh deploy <解开的目录> --no-rollback` | 一样，只是查不过也不切回去：新的一份还在跑，以非零退出，什么都不删。只给 `reset.sh` 用（见「重置成演练的起点」）。`deploy.sh --no-rollback` 经 `ship.sh` 把它传到这里 |

切换的时候（`activate`），在跑的那一份自己构建的文件（照它的 `precache.json`，只往回一份）会放进新一份的 `site/assets/`：切换前打开的页面还会要它那一版的脚本。

### 切换后的检查和回滚

`switch` 和 `deploy` 在切过去以后（`scripts/preview-rollback.ts`）：

1. 等主机：`https://polis.exe.xyz/.well-known/zu-svc` 答 200，最多等一分钟；
2. 读 `https://polis.exe.xyz/version.json`，里面的 `commit` 要等于这份发布的名字（完整提交 SHA）；
3. 只读地跑发布冒烟检查，带缓存头：`scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <SHA>`。

`activate` 自己没跑完（nginx 不认这份的文件、服务没重启成）也算没查过。没查过就切回切换前在跑的那一份，对它做同样的三步，然后不管它查没查过都以非零退出。只有新的一份在跑而且查过了才退出 0。

要上线的就是在跑的那一份时（同一个提交再上线一次：再跑一次 `deploy.sh`、`reset.sh` 多半是这样，或者 `switch` 到在跑的那一份），这次运行以前在跑的就是它自己，没有可回的：查不过它照样在跑，什么都不切，以非零退出，结果是 `no-way-back`，`replaced` 和 `deployed` 是同一份。`/srv/pol-previous` 指的更早的那一份不会被切过去：一次偶然的失败（比如测试目录那会儿没回答）不能让预览往回退。要往回退，就照「回到以前的一份」明说切到哪一份。这条规则是 `scripts/preview-rollback.ts` 的 `rollbackTarget`，由它的测试卡住。

2026-11-25 以前的发布名字是短 SHA，页面里没有 `version.json`，没有可比的提交：切回这样一份时，第 2 步要的是站点**没有**版本文件（404，或者旧的 nginx 用页面回答），冒烟检查不带 `--commit`，其余一样。

倒数第二行说预览最后是哪种状态，同样的内容留在 `/srv/pol-releases/.last-deploy.json`（`scripts/preview-rollback.ts` 的 `Result`），给流水线写运行摘要用：

| `state` | 预览最后 | 退出 |
|---|---|---|
| `live` | 新的一份在跑，查过了 | 0 |
| `rolled-back` | 新的一份没查过；原来那一份又在跑，查过了 | 1 |
| `rolled-back-unhealthy` | 新的一份没查过；原来那一份又在跑，也没查过，要人来看 | 1 |
| `no-way-back` | 新的一份没查过，还在跑：没有之前的一份可回（机器上第一份），它本来就在跑（同一个提交再上线，`replaced` 就是 `deployed`），这次运行说了不回滚（`--no-rollback`，`noRollback` 是 `true`），或者切回去没切成 | 1 |
| `unchanged` | `activate` 在切换以前就停了，原来那一份还在跑 | 1 |

其余字段：`deployed`、`replaced`、`live` 各是 `{name, commit}`（要上线的、切换前在跑的、现在在跑的；没有就是 `null`，旧发布的 `commit` 是 `null`），`check` 和 `rollback.check` 是 `{ok, failed, problem}`（`failed` 是没过的那一步：`activation`、`host`、`version`、`smoke`），`rolledBack`、`rollback.to`、`noRollback`（这次运行带了 `--no-rollback`）、`at`（UTC）。`switch` 或 `deploy` 一开始就删掉上一次的文件：跑完没有这个文件，就是在切换以前停了，预览没动。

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

不用 SSH 的办法是从 Actions 页切回去，见「流水线」。下面是在机器上做，流水线关着或 runner 不在时用。

在机器上，以拥有 `/srv/pol-releases` 的账号（向导以前是 `exedev`，以后是 `pol-deploy`）用现在这份的脚本切回去；nginx 和 systemd 的文件跟着换回那一份的，不重装任何东西，切完照上面查一遍，查不过再切回来：

```bash
owner=$(stat -c %U /srv/pol-releases)
cd / && sudo -u "$owner" -H bash /srv/pol/deploy/polis.exe.xyz/install.sh switch /srv/pol-previous   # 上一份
cd / && sudo -u "$owner" -H bash /srv/pol/deploy/polis.exe.xyz/install.sh switch <名字>             # /srv/pol-releases 里的任意一份
```

`activate` 只切不查，也不留结果；`switch` 就是 `activate` 加上检查和回滚。

对在跑的那一份再 `activate` 一次不改变什么：还是这一份在跑，`/srv/pol-previous` 不变，文件一样，服务再重启一次。切回去以后，被换下的那一份成为 `/srv/pol-previous`。脚本和发布是两回事：脚本只动传给它的那个目录，所以 2026-11-25 以前的发布（里面没有 `install.sh`）也能这样切回去。

切回去换回的是代码，不是数据：`/srv/pol-data` 原样留着。新的一份要是改了盘上数据的样子、旧的一份读不懂，切回去就不够，退路是从每天的备份恢复（「数据备份」），最多丢一天的测试数据。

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

`install.sh` 不假定由哪个账号跑。要 root 的都经 `sudo`，全部列在脚本里的一张表上，每条的参数都是固定的，不随发布变；`install.sh privileged` 把它们打印出来，给跑安装的账号配 sudoers 用的就是这张表。前一段每次切换都跑；接着的一条 `rm -rf /srv/pol-releases/.removed /srv/pol-releases/.incoming/.removed` 每次 `deploy` 都跑，删旧发布和别的账号装到一半留下的东西用；后一段只在机器上缺 Node、nginx 或中继时跑。`install.sh allowed` 问 `sudo`（`sudo -n -l`，什么都不执行）跑它的账号能不能不输密码地跑表上的每一条，不能就以非零退出并列出是哪几条。

跑安装的账号是拥有 `/srv/pol-releases` 和里面一切的那一个：向导以后是 `pol-deploy`，以前是 `exedev`。它装出来的文件要能被 nginx 和主机的账号（`exedev`）读到（umask 022，`sudo` 和 systemd 的默认值）。`pol-deploy` 的 sudoers 文件 `/etc/sudoers.d/pol-deploy` 是从这张表生成的，不手写（见「流水线的 runner」）；`exedev` 有完整的 sudo。新机器上 `/srv/pol-releases` 由向导或 `deploy.sh` 建好；`/srv/pol-data` 要先手工建一次：`sudo mkdir -p /srv/pol-data && sudo chown exedev:exedev /srv/pol-data`。

### 不碰机器的验证

- `scripts/preview-deploy.test.ts`（`npm run verify` 里跑）：两半对着一个临时目录真跑，`sudo`、`systemctl`、`nginx`、`curl` 由 `scripts/preview-machine/` 顶替。安装、切换、连切两次、切回旧的一份、装到一半断掉、短 SHA 的旧发布、数据目录不被读，都在这里；还有磁盘不够时停在切换以前、留五份、切回去过的不当旧的删、别的账号装的也删得掉。`deploy.sh` 从构建经 SSH（顶替成在临时目录上跑）一路到上线，机器上没有 `pol-deploy` 时以 SSH 账号装；`deploy.sh --no-rollback`（`reset.sh` 就这样跑它）查不过时新的一份留在跑、原来那一份不再启动，不带它同样的失败就切回去；`ship.sh` 在发布归 `pol-deploy` 以后以它装、有账号但发布还不是它的时候仍以 SSH 账号装、没有发布目录时建给装的那个账号。
- `scripts/preview-releases.test.ts`（同上）：删哪几份、磁盘够不够这两个决定本身，拿写死的例子喂。
- `scripts/preview-rollback.test.ts`（`npm run verify` 里跑）：选哪一份回滚、旧发布怎么查、各种结局的纯函数测试；再对着临时目录和一个顶替的站点（`scripts/preview-machine/site.ts`）真跑 `install.sh`：新的一份上线、版本不对回滚、冒烟不过回滚、回滚后还是不健康、没有可回的、同一个提交再上线时查不过（不往回退）、`--no-rollback` 查不过也不切回去、切到短 SHA 的旧发布、`activate` 切换后停下、从没有依赖的检出跑。
- `scripts/rehearse-preview-deploy.sh`（只在本机跑）：真的构建、真的 `npm ci --omit=dev`，从装好的那一份起一个真的主机和目录，前面放顶替的站点，`switch` 上线并查过；磁盘看的是本机真的 `df`，再装一次磁盘不够和旧发布多于五份的情形；最后把同一个包当成另一个提交装上，版本对不上，切过去、查出来、切回来。
- `scripts/preview-sudoers.test.ts`（同上）：表上的每个命令都有绝对路径，`install.sh` 只经这张表用 `sudo`，生成的 sudoers 过得了 `visudo -c`；`install.sh allowed` 对少了一条的 sudo 会失败并说出那一条。
- `scripts/preview-job.test.ts`（同上）：流水线的决定本身，拿写死的历史喂。自动上线的一个提交往不往前（`forward`：同一个而有查过的记录就跳过、没有就再查一遍；已经包含，检出的 `origin/main` 比在跑的旧时也算；更新；互不包含；在跑的是从分支上的、或者检出里没有那个提交；短 SHA 的旧发布；不在 `main` 上的提交），`.last-deploy.json` 什么时候算在跑的那份查过了（`checkedOnRecord`）；手动运行拿填的提交做什么（`manual`：不是这个仓库的提交、不在 `main` 上的拒绝，留着的就切、短 SHA 的旧发布也算留着，没留着的就构建，早于 `build.sh` 而没留着的拒绝）；一次运行是红是绿；还有运行摘要的每一行和备份多久算太旧。
- `scripts/deploy-workflow.test.ts`（同上）：上线 workflow 本身：只由 `CI` 在 `main` 上的 `workflow_run`（只认 `push`）和 `workflow_dispatch`（只要一个 `commit`）触发；手动的三个任务 `look`、`build`、`manual` 的次序和各自什么时候跑，CI 的运行一个都不起；在机器上的任务 `runs-on` 等于 `RUNNER_LABEL`、构建在托管机器上；两种上线在一个 `cancel-in-progress: false` 的并发组里；各任务的权限，不用存在 GitHub 里的凭据；填的提交只经环境变量进 `look`；检出是带历史的 `github.sha`、不留凭据；自动上线取触发它的那次 CI 的 artifact，手动构建上传得和 CI 一样（同名、可覆盖、留一天）；`job.sh` 拿到的参数；不提 `reset.sh` 和 `--no-rollback`。
- `scripts/preview-deploy.test.ts` 的「the deploy job」一节（同上）：`job.sh` 从一份带历史的 `main` 检出真跑，GitHub 的 REST API 由 `scripts/preview-machine/github.ts` 顶替：更新的上线、已经包含的和同一个跳过、重跑时检出的 `origin/main` 比在跑的旧也照样跳过、切过去以后被杀掉的上线重跑时把在跑的那份再查一遍（健康就绿、不健康就红，都不切）、在跑的那份没有查过的记录时跳过要说出来、短 SHA 的旧发布、查不过回滚而红、sudo 权限过期停在动任何东西以前、磁盘不够和 `npm ci` 断掉都红而且不留解开的东西、artifact 删不掉只警告、浅克隆说不清而停。手动运行（`look` 再 `manual`）：不在 `main` 上的、不是 40 位 SHA 的（填的东西不进日志）、不从 `main` 跑的都拒绝；切回机器上留着的旧一份，不构建；没留着的先构建再装、删 artifact；查不过回滚而红；看完以后被一次上线清掉就停、说再跑一次；看完以后又装上了就切过去、删没用上的 artifact；sudo 权限过期停在动任何东西以前。
- `scripts/rehearse-preview-deploy.sh` 的第 10 到 14 步：同一个 `job.sh` 从本仓库的一份真克隆跑。10、11 是自动上线：在跑的就是 HEAD、而且查过了时跳过并删 artifact；HEAD 之后的一个提交真 `npm ci` 装上、版本对不上、回滚，运行红，包和解开的目录都不留。12 到 14 是手动运行：不是 40 位 SHA 的和不在 `main` 上的在构建以前拒绝，没留着的要构建；切到机器上留着的一份，不构建不装；再切回 HEAD。

## 流水线

推到 `main` 而且 CI 过了的提交，自己上到预览，不用人动。workflow 是 `.github/workflows/deploy-preview.yml`，它在机器上跑的步骤是 `job.sh`，要做的决定和运行摘要在 `scripts/preview-job.ts`。上线还是 `install.sh deploy` 那一套：装、切、查、查不过回滚，和手动上线一样；不同的是流水线跑的是 runner 检出里的那份 `install.sh`，不是发布自带的那份（「一次运行做的事」第 3 步）。

### 什么时候跑

- 由 `workflow_run` 触发：`CI` 跑完（`completed`），分支 `main`。任务的 `if` 再要三条：那次 CI 的结论是 `success`，事件是 `push`，分支是 `main`。合进 `main` 的 PR 和直接推到 `main` 都是一次 `push`，都上线；PR 自己的 CI 不上线（PR 的分支也可以叫 `main`，所以要看事件）。
- `workflow_run` 的 workflow 总是用默认分支上的那份文件跑，`github.sha` 是事件来时（CI 跑完时）`main` 最新的提交，不一定是 CI 跑的那个；要上线的是 `github.event.workflow_run.head_sha`。重跑一次运行，`github.sha` 不变，这时 `main` 可能已经往前走了。所以改这个 workflow，要合进 `main` 才生效。
- 也可以由人在 Actions 页上点 Run workflow（`workflow_dispatch`），填一个 `main` 上的提交，上它或者切回它，见「从 Actions 页手动上线和回滚」。
- 权限只有 `contents: read`（检出）和 `actions: write`（从 CI 的运行取 artifact，用完删掉）。GitHub 里不存这台机器的 SSH 钥匙或别的长期凭据：用的只有这次任务自己的 `GITHUB_TOKEN`，任务完就失效。
- 不碰 `reset.sh`。

### 在哪里跑、一次跑几个

- `runs-on: polis-preview`（`runner.env` 的 `RUNNER_LABEL`），即机器上的 runner，以 `pol-deploy` 跑（见「流水线的 runner」）。`timeout-minutes: 30`。
- 一个并发组 `polis-preview`，`cancel-in-progress: false`，写在任务上：在跑的上线不会被取消，一直跑完。等着的只留一个：又排进来一个，GitHub 就取消原来等着的那个，所以连着合进几个提交时，跑完正在跑的，接着只跑最后排进来的那个。写在任务上而不是 workflow 上，是为了让 `if` 没过而跳过的任务不占这个组：没过的 CI 触发的上线，还有每次运行里另一种上线的那个任务（自动上线的运行里的 `Deploy by hand`，手动运行里的 `Deploy`）。GitHub 的文档没明说这一点，第一次真跑时核对：看什么、假设错了是什么样子，见 [RUNBOOK.md](RUNBOOK.md) 验收第 3 步。
- 已知的缺口：排进组的次序是各次 CI 跑完的次序，不是提交的次序。一个上线在跑时，后合进的 Y 的 CI 先跑完、先排进来，先合进的 X 的 CI 后跑完、后排进来，Y 那个等着的就被取消；轮到 X 时它比在跑的新，就上了 X，Y 要等下一次合进 `main` 或者手动上线。预览不会往回走，只是少了一步。
- runner 离线（机器重启、服务停了）：任务排着等它，不马上失败；排了 24 小时还没人接，GitHub 让它失败。CI 的 artifact 只留一天，等太久的那个提交要等下一次合进 `main`，或者手动上线。

### 一次运行做的事

1. `actions/checkout`，`fetch-depth: 0`、`persist-credentials: false`：全部分支和全部历史，`.git` 里不留 token。比祖先关系要历史，所以不浅取。它先把所有分支取下来，`main` 已经不在 `github.sha` 时，再把 `origin/main` 拨回 `github.sha`，检出的就是它：不一定是 `main` 最新的提交，重跑时更不是。之后的提交照样在历史里，只是 `origin/main` 可能比在跑的那份旧。
2. `actions/download-artifact` 从触发它的那次 CI 运行（`run-id`，用任务的 token）取 `pol-release-<SHA>`，放进 `$RUNNER_TEMP/release`。
3. `job.sh automatic <SHA> <CI 运行> <目录>`，从检出里跑：
   1. `install.sh allowed`：机器上的 sudoers 跟检出里的 `install.sh` 对不上，就停在动任何东西以前，运行红。去跑 `deploy/polis.exe.xyz/runner-setup.sh sudoers`，再重跑这次运行。
   2. 只往前走（`preview-job.ts forward`）：在检出里按 git 的祖先关系比，不比时间。提交不在 `origin/main` 上就拒绝（红）；没有在跑的就上；在跑的就是这个提交，或者在跑的那份已经包含它，就**跳过**，运行绿。但在跑的就是这个提交、而 `.last-deploy.json` 没说它查过了（上一次上线切过去以后、查完以前被停了：30 分钟超时、runner 重启；或者它是流水线以前上的），就不跳过，用检出里的 `install.sh switch` 把它再查一遍：什么都不切，服务重启一次，查过了绿，查不过红、不回滚，和同一个提交再上线一样。在跑的那份更新、已经包含它时照样跳过，但没有它查过的记录时，摘要第一行后面加一句 `no passed check of <名字> is on record, so this run says nothing of its health`：这次绿不说明在跑的那份健康。包不包含只比这两个提交，不看 `origin/main`：重跑时 `origin/main` 可能比在跑的那份旧，那份照样算数，预览不会往回走。在跑的那份不包含它（它更新、两者互不包含、在跑的是从分支手动上的、或者检出里没有那个提交），就上；所以从分支手动上的那份，要等到一个它不包含的 `main` 提交过了 CI 才换下。在跑那份的提交读它页面里的 `version.json`；2026-11-25 以前用短 SHA 命名的旧发布没有这份文件，就在检出里把短 SHA 解成提交。检出是浅克隆或者没有 `origin/main` 时说不清，停，红。
   3. 上：把包解进 `/srv/pol-releases/.incoming/<SHA>/`，删掉包，跑**检出里的** `install.sh deploy`。不用发布自带的那份：`allowed` 问的是检出里这份，旧发布也没有自带的。
   4. 装上了或者跳过了，就删掉这个 artifact（REST 的 `DELETE /repos/<owner>/<repo>/actions/artifacts/<id>`，要 `actions: write`）。删不掉只在日志里警告，运行红绿照旧，GitHub 一天后自己删。在装上以前停了，artifact 留着，修好以后重跑这次运行还用得上。
   5. 写运行摘要，日志里一份，运行页上一份。

运行绿：跳过了；或者新的一份在跑、查过了、没回滚；或者在跑的那份再查了一遍、查过了。其余都红：停在切换以前、回滚了（回滚后健康也红）、没有可回的、再查一遍没过。没有一次运行会在在跑的就是它、却没有查过的记录时绿着结束。

### 运行摘要

第一行说结局（`### Preview: …`，和 `install.sh` 倒数第二行同一句，或者跳过、停下、拒绝的原因），下面一张表：

| 行 | 是什么 |
|---|---|
| Run | 怎么来的：`automatic, after CI passed on main:` 加那次 CI 运行的链接；手动的是 `by hand (Run workflow), started by @<谁>:` 加这次运行的链接，别人点了重跑再加 `, run again by @<谁>` |
| Commit | 这次运行要上的提交 |
| Deployed、Replaced | 切过去的那份、切换前在跑的那份；没切就是 `nothing` |
| Live now | 运行完在跑的那份；跳过和停下时也写 |
| Check | 查的结果：`passed`，或者没过的那一步和原因；没切就是 `not run` |
| Rolled back | 回没回滚、回到哪一份、那一份查没查过 |
| Release artifact | 删了，还是留着、为什么；手动切到机器上留着的那份时是 `none: nothing was built for this run` |
| Newest backup | 最近一次备份（`/srv/pol-backups/last.json`）多久以前；超过两天或者没有就加 ⚠️，上一次备份没成也写出来 |

### 从 Actions 页手动上线和回滚

不用 SSH，有这个仓库写权限的人就能把 `main` 上的任意一个提交放到预览上：切回以前的一份（回滚），把刚回滚掉的再上一次，或者把错过的那个提交补上。生产不受影响，也不碰 `reset.sh`。

怎么做：Actions → Deploy preview → Run workflow。

- Use workflow from 选 `main`。手动运行用的是选的那个分支上的 workflow 文件和脚本，所以别的分支一律拒绝（红），不动任何东西。
- `commit` 填完整的 40 位 SHA（`0-9`、`a-f`），不收短 SHA、分支名或 tag。从哪里抄：以前运行摘要里的 `Deployed`、`Replaced`，`git log origin/main`，或者 `version.json` 的 `commit`。机器上留着的那几份（「磁盘和留几份」）切回去最快。

一次手动运行有三个任务：

1. **Look on the machine**（`job.sh look`，在机器上，不进并发组，不动任何东西）：先看填的是不是 40 位 SHA，不是就拒绝（红）；为了不让填的东西进日志，拒绝的话里不重复它。再在 `main` 的检出里看（`preview-job.ts manual`）：不是这个仓库的提交、不在 `main` 上（PR 自己的提交合并以后不在 `main` 上，在的是合进 `main` 的那一个），拒绝；机器上留着它的发布，就不用构建；没留着，就要构建。没留着、而且早到还没有 `build.sh` 的提交做不出发布，拒绝。拒绝都在构建和安装以前，运行红，摘要第一行是 `### Preview: refused: …`。
2. **Build the release**（只在没留着时跑，在 GitHub 的托管机器上）：照 CI 的做法，用那个提交自己的 `build.sh` 构建，存成这次运行的 artifact `pol-release-<SHA>`，一天后 GitHub 自己删。要几分钟。
3. **Deploy by hand**（`job.sh manual`，在机器上，和自动上线同一个并发组 `polis-preview`）：先 `install.sh allowed`，同自动上线。再看一遍留没留着，因为看完到这一步之间可能跑过一次自动上线：
   - 留着：用检出里的 `install.sh switch <名字>` 切过去，不装、不构建，几秒就好。2026-11-25 以前用短 SHA 命名的旧发布也算留着：短 SHA 在检出里解出来就是这个提交，就切到它。
   - 没留着：装上构建好的那份，和自动上线第 3 步一样（`install.sh deploy`），然后删掉 artifact。
   - 看的时候没留着、这时又留着了：切过去，构建出来的 artifact 没用上，照样删掉。看的时候留着、这时被一次自动上线清掉了：这次运行没构建，停下，红，再点一次 Run workflow 就会构建。

切过去以后照常查，查不过回滚到原来那一份，运行红。手动运行不问「只往前走」：往回走就是它的用处。填的是正在跑的那一份，就是把它再切一次：文件不变，`/srv/pol-previous` 不变，服务重启一次，再查一遍；查不过也不回滚，摘要说它本来就在跑、什么都没切。

运行摘要同「运行摘要」：`Run` 说是手动的、谁点的，`Replaced` 是被换下的那一份，`Deployed` 是切过去的那一份。Look on the machine 那个任务的摘要另有一行 `Looked on the machine: …`，说它为什么要构建或不用构建。

要知道的：

- 手动和自动在同一个并发组里，不会同时跑；在跑的不会被取消。但等着的只留一个：手动运行排着时又排进来一个自动上线，GitHub 就取消手动那个（反过来也一样）。被取消了就再点一次。
- 手动切回去只管到下一次自动上线：之后合进 `main`、CI 过了的提交比切回的那份新，就会照常上去。要让预览回到 `main`，再合一个提交，或者手动上 `main` 最新的那个提交。切回去以后别重跑坏提交的 CI：它过了，就又上去了。
- 手动运行时机器上要有 runner，sudoers 要是新的（「sudo 权限」），和自动上线一样。
- Actions 页上关掉了 Deploy preview（[RUNBOOK.md](RUNBOOK.md)），手动运行也就没有了，只能在机器上切（「回到以前的一份」）。

### 磁盘（25 GB）

- 包：解开就删。`$RUNNER_TEMP` 在每个任务开始和结束时由 runner 清空。
- 解开的目录：要么成了发布，要么由 `job.sh` 删掉；`install.sh` 自己停下时也删。
- 检出：只有一份，在 runner 的 `_work` 里，下次任务 `git clean -ffdx` 后接着用，不会一次多一份。
- 发布：留五份（见「磁盘和留几份」）。
- 没管的：`pol-deploy` 的 npm 缓存（`/var/lib/pol-deploy/.npm`）会慢慢变大，要人偶尔看看。

## 流水线的 runner

流水线的上线任务跑在这台机器自己的一个 GitHub Actions 自建 runner 上，GitHub 里不存这台机器的任何 SSH 钥匙。这个 runner 只能由人在机器上装：要仓库设置里的登记 token，和机器上的 shell。

用这个 runner 的只有上线 workflow `.github/workflows/deploy-preview.yml`（见「流水线」）。runner 没装上、或者不在线时，排给它的上线任务等着它，预览不动；这时要上线就从笔记本跑 `deploy.sh`（「上线」）。

### 账号和标签

写在 `runner.env` 里，只写在那里；`deploy.sh` 和向导都读它。上线 workflow 的 `runs-on` 就是 `RUNNER_LABEL`，别的 workflow 都不写这个标签。

| 名字 | 值 | 是什么 |
|---|---|---|
| `DEPLOY_ACCOUNT` | `pol-deploy` | 系统账号，没有登录 shell（`/usr/sbin/nologin`），密码锁着，家目录 `/var/lib/pol-deploy`。runner 的服务以它跑；向导把 `/srv/pol-releases` 里的一切交给它以后，`deploy.sh` 也以它装 |
| `RUNNER_LABEL` | `polis-preview` | runner 唯一的标签。登记时加 `--no-default-labels`，没有 `self-hosted`、`Linux`、`X64`：写 `runs-on: self-hosted` 的任务不会落到这里 |
| `RUNNER_NAME` | `polis` | 仓库设置里 runner 的名字 |
| `RUNNER_REPOSITORY` | `zuchiangmai/pol` | 只登记在这个仓库（仓库级），不在组织级 |

runner 程序在 `/var/lib/pol-deploy/actions-runner`，任务的工作目录是里面的 `_work`，和 `/srv` 在同一块盘上。systemd 单元名字形如 `actions.runner.zuchiangmai-pol.polis.service`，准确的写在那个目录的 `.service` 文件里。runner 自己升级（登记时没加 `--disableupdate`）。

### 为什么是一个账号

多年来发布都是 `exedev` 经 SSH 装的。如果 runner 用另一个账号，它就得能在别人的发布里写东西：切换时把在跑那一份的 `site/assets/` 文件放进要切过去的那一份（切回一份 `exedev` 装的旧发布就是这样），而 `tar` 和 `npm ci` 解出来的目录不带组写权限，靠组和 umask 补不全。所以向导一次把 `/srv/pol-releases` 整个交给 `pol-deploy`，以后不管是 runner 还是 `deploy.sh` 都以它装，没有第二个属主。

`deploy.sh` 以谁装只看 `/srv/pol-releases` 这个目录本身归谁（见「上线」），所以属主就是开关，没有两个账号都在写的时候：

- 交出去以前：一切是 `exedev` 的，`deploy.sh` 以 `exedev` 装；runner 要到第 6 步才登记，还接不到任务。
- 交的时候：向导先查机器上没有 `install.sh` 在跑，先改里面的一切，最后才改目录本身。中途断了，目录还是 `exedev` 的，部署还以 `exedev` 做，里面已经改过的那些它写不进去：再跑一遍向导把它改完。交的时候不能有部署在跑，这一点只能由人保证（Actions 页上没有在跑的、没有人在跑 `deploy.sh`），向导问一句。
- 交出去以后：一切是 `pol-deploy` 的，`deploy.sh` 和 runner 都以它装。sudo 权限在这之前一步装好，所以交出去的那一刻 `pol-deploy` 就能装。

`/srv/pol`、`/srv/pol-previous` 是 root 的软链，`/srv/pol-data` 还是 `exedev` 的，都不动；主机和中继照旧以 `exedev` 跑，只读发布。交出去以后，手动上线用的正是流水线有的那些 sudo 权限，不多不少。

### sudo 权限

`/etc/sudoers.d/pol-deploy` 由 `scripts/preview-sudoers.ts` 从 `install.sh privileged` 生成：每一行换成命令的绝对路径（`COMMANDS`），后面是一字不差的参数；`=`、`,`、`:`、`\` 按 sudoers 转义，没有参数的写 `""`（不写就是「任何参数」），带通配符或引号的参数拒绝生成。`pol-deploy` 只能以 root 不输密码地跑这些行，别的都不行。

- `install.sh` 多了一个表上没有绝对路径的命令，`npm run verify` 失败（`scripts/preview-sudoers.test.ts`），要先在 `COMMANDS` 里加上。
- 表上的行变了（加一行、改参数），合进 `main` 以后机器上的 sudoers 不会自己变：在 `main` 的检出上跑 `deploy/polis.exe.xyz/runner-setup.sh sudoers` 重新生成并装上。机器上的是不是还够用，`sudo -u pol-deploy -H bash <检出>/deploy/polis.exe.xyz/install.sh allowed` 看得出；上线任务在安装以前先跑它，不够就停在动任何东西以前。

这张表限制的是 `sudo` 能跑什么，不是这个账号能做到什么：表上的行会把在跑那一份发布里的 `nginx.conf`、`pol.service` 拷进 `/etc`，再以 root 重启，而发布是 `pol-deploy` 写的。能让任务跑在这个 runner 上的人，就能拿到这台机器的 root。所以：

- 只有上线 workflow 写 `runs-on: polis-preview`，它不由 pull request 触发；
- 来自 fork 的 pull request 的 workflow 关掉（私有仓库；公开仓库只能设成要批准，见「当天查到的」）；
- 能写这个仓库的人都是信得过的合作者，这是一台测试机器，这个风险接受；
- 生产（zuchiangmai.com）不用这个 runner，也不在这台机器上：生产是另一台机器，照旧由人从笔记本手动发布（`deploy/zuchiangmai.com/`），那里没有 runner。

### 装上（由人做一次）

```bash
git switch main && git pull
deploy/polis.exe.xyz/runner-setup.sh
```

在笔记本上跑，它经 SSH 到机器（和 `deploy.sh` 一样），GitHub 那边用登录好的 `gh`（要是仓库的 admin）；没有 `gh` 就打开网页，让人把看到的抄回来。每一步先看，已经是那样就跳过，所以再跑一遍就是检查一遍。下面是它做的每一步和怎么核对，不用向导也照这个做：

1. **在哪里跑。** 检出是 `origin/main`（sudoers 由这里的 `install.sh` 生成），`ssh polis.exe.xyz` 通，那个账号能免密 `sudo`，机器是预览的 `polis`、不是生产。
2. **账号。** `sudo useradd --system --user-group --create-home --home-dir /var/lib/pol-deploy --shell /usr/sbin/nologin pol-deploy`。核对：`getent passwd pol-deploy` 最后一栏是 `/usr/sbin/nologin`，`sudo passwd -S pol-deploy` 第二栏是 `L`。
3. **sudo 权限。** `ssh polis.exe.xyz 'bash -s privileged' < deploy/polis.exe.xyz/install.sh | node scripts/preview-sudoers.ts pol-deploy <提交>`，先 `sudo visudo -cf` 查过，再 `sudo install -o root -g root -m 0440` 装成 `/etc/sudoers.d/pol-deploy`（文件名不能带点，sudoers.d 会跳过）。核对：在笔记本上 `ssh polis.exe.xyz 'cd / && sudo -u pol-deploy -H bash -s allowed' < deploy/polis.exe.xyz/install.sh` 说 `allowed`；`sudo -u pol-deploy -H sudo -n -l /usr/bin/true`、`… rm -rf /srv/pol-data`、`… systemctl stop pol` 都被拒。
4. **发布归它。** 先确认没有部署在跑（Actions 页上没有在跑的，没有人在跑 `deploy.sh`，`pgrep -af 'polis[.]exe[.]xyz/install[.]sh'` 什么也没有），再先改里面、最后改目录本身：`sudo find /srv/pol-releases -mindepth 1 -exec chown -h pol-deploy:pol-deploy {} + && sudo chown pol-deploy:pol-deploy /srv/pol-releases`（机器上还没有这个目录就 `sudo install -d -o pol-deploy -g pol-deploy -m 0755 /srv/pol-releases`）。在 sudo 权限之后做，交出去的那一刻 `pol-deploy` 就能装。核对：`sudo find /srv/pol-releases ! -user pol-deploy | wc -l` 是 `0`，`exedev` 还读得到 `/srv/pol/package.json`；之后 `deploy.sh` 的第一行说 `as pol-deploy, who owns /srv/pol-releases`。
5. **下载并核对 runner。** 版本取 actions/runner 最新的 release；SHA-256 有三处：release 说明里的 `BEGIN SHA linux-x64`、release 文件的 digest、仓库「New self-hosted runner」页上 Download 一段的 `shasum -a 256 -c` 那一行，三处一致才下载。以 `pol-deploy` 下载到 `/var/lib/pol-deploy/actions-runner`，`sha256sum -c` 过了才解开；缺系统库就以 root 跑那里的 `./bin/installdependencies.sh`。
6. **登记。** token 从仓库 Settings → Actions → Runners → New self-hosted runner 页上 Configure 一段（或 `gh api -X POST repos/zuchiangmai/pol/actions/runners/registration-token`），一小时内有效。以 `pol-deploy`：`ACTIONS_RUNNER_INPUT_TOKEN=<token> ./config.sh --unattended --url https://github.com/zuchiangmai/pol --name polis --labels polis-preview --no-default-labels --work _work --replace`。token 走环境变量不上命令行；URL 是仓库的，所以是仓库级。核对：有了 `.runner` 文件。
7. **服务。** 在 runner 目录以 root：`./svc.sh install pol-deploy`、`./svc.sh start`（`svc.sh install` 写好 systemd 单元并 `enable`，所以开机就起）。Ubuntu 上再按 GitHub 的说明让 needrestart 不去重启它（`/etc/needrestart/conf.d/actions_runner_services.conf`）。核对：`systemctl show -p User -p UnitFileState -p ActiveState <单元>` 是 `pol-deploy`、`enabled`、`active`。
8. **重启后自己回来。** `sudo systemctl reboot`，等机器回来：单元是 `active`，不用人动。预览会停一分钟左右，挑没有部署在跑的时候。
9. **在线、空闲。** Settings → Actions → Runners 里 `polis` 是 Idle，标签只有 `polis-preview`；或 `gh api repos/zuchiangmai/pol/actions/runners` 里 `status` 是 `online`、`busy` 是 `false`。
10. **fork 的 workflow。** Settings → Actions → General。私有仓库：「Fork pull request workflows」里不勾「Run workflows from fork pull requests」，核对 `gh api repos/zuchiangmai/pol/actions/permissions/fork-pr-workflows-private-repos` 的 `run_workflows_from_fork_pull_requests` 是 `false`。公开仓库没有关掉它的开关：「Approval for running fork pull request workflows from contributors」选「Require approval for all external contributors」，并把这一点记下来。
11. **能不能只给一个 workflow 用。** GitHub 只在组织的 runner group 上能限定 workflow（要看计划给不给）；登记在仓库上的 runner 不在任何 group 里。到组织的 Settings → Actions → Runner groups 看，记下计划和答案。设计按「不能」做。
12. **生产不共用。** 仓库（和组织，看得到的话）的 runner 只有 `polis`；`.github/workflows` 里只有上线 workflow 写 `polis-preview`；生产是另一台机器，上面没有 runner。

向导最后打印第 8、10、11、12 步的答案，抄进下面的表。

### 当天查到的

| 问的事 | 答案 | 哪天查的 |
|---|---|---|
| 能不能把 runner 限定给上线 workflow 一个用（组织的计划、runner group 有没有「Selected workflows」） | （待填） | |
| 来自 fork 的 pull request 的 workflow 是否关掉（仓库公开还是私有，设的是什么） | （待填） | |
| 重启后 runner 自己回来、在设置里是 Idle | （待填） | |
| 生产没有 runner、不是这台机器 | （待填） | |
| 装的 runner 版本和它的 SHA-256 | （待填） | |

### 重新登记

- **机器重建了。** 从「装上」的第 1 步重新跑向导。新机器上没有 `.runner`，第 6 步带 `--replace` 登记，接管 GitHub 上同名的那个旧登记；旧的那个要是已经不在了也一样。之后照常 `deploy.sh` 一次，把发布放回去。上线脚本不建也不改数据目录：在那以前先建 `/srv/pol-data`（「要 root 的命令」最后一段）。旧机器的盘要是没了，数据和备份一起没了：备份在同一块盘上，这一期没有机器以外的备份（「备份里没有什么」）。上线以后照「装上定时器」把备份装回去。
- **GitHub 把它删了。** 自建 runner 14 天没连上 GitHub 会被自动删掉。再跑向导：第 6 步看到 `.runner` 时选重新登记，它先停掉并卸下服务，用删除 token（Settings → Actions → Runners → `polis` → Remove 页上那一行，或 `gh api -X POST repos/zuchiangmai/pol/actions/runners/remove-token`）跑 `./config.sh remove`，再重新登记，第 7 步把服务装回去。
- **标签或名字要改。** 改 `runner.env`，跟上线 workflow 的 `runs-on` 一起改，再照上一条重新登记（`config.sh` 不能改已登记的 runner 的标签）。
- **runner 暂时离线**（机器重启、服务停了）：GitHub 上它显示 Offline，排给它的任务排着队等它，不马上失败；它回来就接着跑。排了 24 小时还没有 runner 接，GitHub 让那个任务失败。

## 重置成演练的起点

```bash
deploy/polis.exe.xyz/reset.sh
```

把预览放回升级演练的起点，代码是 `main` 上最新的一份：城刚建好，V0.2 的数据导入完，还没有人迁移。它先核对 HEAD 就是 `origin/main`，停主机，把 `/srv/pol-data` 改名成 `/srv/pol-data.reset-<时间>`（只留最新的一份；`/srv/pol-data` 里还没有 `city.json`，说明上一次已经把城的数据挪开、没跑到建城就停了，这次就不挪、不删，留着上一次挪开的那份），再跑 `deploy.sh --no-rollback`；主机在空目录上启动，新建城，导入 `/srv/pol-upgrade` 里的 V0.2 数据，最后打印导入报告，有失败就以非零退出。

重置时上线**不回滚**：原来在跑的那一份用的是刚挪开的数据，切回它，它会在空目录上另建一个城。所以切过去以后查不过，新的一份照样在跑，`reset.sh` 在打印导入报告以前就以非零退出，倒数第二行是 `preview: unhealthy, and not rolled back, as this run was told (--no-rollback): …`，结果文件里 `state` 是 `no-way-back`、`noRollback` 是 `true`。（`main` 上最新的一份本来就在跑时，说的是 `live already before this run`：同一个提交再上线，本来也不切。）这时看 `journalctl -u pol`，修好以后再跑一次 `reset.sh`。要回到重置以前，就是把挪开的数据放回去再切回原来那一份，由人来做。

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

**`last.json` 停在一次 `"ok": true` 上不动了**，多半是切回了加进备份以前的发布（2026-11-25 以前做的那几份）。单元跑的是在跑那一份里的 `scripts/data-backup.ts`，旧发布里没有这个文件：`node` 起不来，单元每天都是 failed，可是 `last.json` 是脚本写的，脚本没跑就没人改它，还留着最后一次成功的 `"ok": true`。所以别只看 `ok`：

- 看 `snapshotAt` 有多旧：每天都备份的话，它不会早于一天多以前。每次上线运行的摘要里 `Newest backup` 一行写它多久以前，早于两天或者没有就加 ⚠️；
- 看 `systemctl status pol-backup.service`（或 `systemctl --failed`）：单元是 failed，`journalctl -u pol-backup.service` 里是 `node` 找不到 `scripts/data-backup.ts`。

切回到一份加进备份以后做的发布，第二天的备份就照常。机器上只留五份（见「磁盘和留几份」），所以等加进备份以后做的发布在机器上攒够五份，旧的那几份都删了，这种情况就不会再有。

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
