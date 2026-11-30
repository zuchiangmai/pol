# polis.exe.xyz

pol 的公开预览：设备页面和主机，同在 https://polis.exe.xyz 一个源下；did:zu 目录和城的索引是测试环境的 https://devplc.zuzalu.ink（`deploy/devplc.zuzalu.ink/`）。机器在 exe.dev，名字 `polis`（exe.dev 的机器名至少 5 个字符，`pol` 建不了）。标签 `zuzalu`，另加 `seas4`：本机的 SSH 钥匙只认 `seas4`。

## 现在是哪一版

打开 https://polis.exe.xyz/version.json 看完整提交 SHA、UTC 构建时间和构建是否带有已跟踪的未提交改动。该文件每次重新验证，不由 service worker 提供缓存副本。

```bash
node scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit <完整的 SHA>
```

## 从笔记本上线

用有预览 SSH 权限的账号和已安装构建依赖的干净检出执行 `deploy/polis.exe.xyz/deploy.sh`。`build.sh` 把当前提交和页面做成一个 tar.gz；`ship.sh` 把它交给拥有 `/srv/pol-releases` 的账号；`install.sh` 安装该版自己的运行依赖，再切换。机器重建后先以 `exedev` 建好 `/srv/pol-data`。

装完依赖才把 `.incoming` 中的目录计为发布。新装至少需 1 GiB 可用空间。上线后保留最近安装的五份，其中始终保留当前和上一份。切换使用目标版的 nginx、systemd 和中继配置，保留切换前页面仍会请求的构建资源：上一版的全部，以及它还留着的 7 天内的构建。部署共用机器上的锁，只更换代码与配置。

切换后等主机，向本机的 nginx（`http://127.0.0.1:8000`，exe.dev 的代理把公网请求转到这个端口）核对版本并跑只读冒烟。失败时恢复切换前的一份并重新检查，退出非零。若任务中断，下次切换会使用 `.pending-switch.json` 里的原版本恢复检查。`.last-deploy.json` 是结束时的结果。

检查不走公网域名：exe.dev 在机器的 `/etc/hosts` 里把 `polis.exe.xyz` 指向机器自己的地址，那里没有 HTTPS，从机器上连不上。公网这一段由人在机器外面用上一节的命令核对。

### 手动切回已安装的发布

在预览机器上执行。回滚需要与当前数据兼容，数据不会切换；旧版读不动时按下节恢复。

```bash
owner=$(stat -c %U /srv/pol-releases)
cd / && sudo -u "$owner" -H bash /srv/pol/deploy/polis.exe.xyz/install.sh switch /srv/pol-previous
```

也可把最后一个参数换成发布目录的名字。若当前运行的版本早于脚本拆分，请从当时用于上线的 `main` 检出执行同一命令。

## CI 发布产物

托管的 `Verify` 对 `main` 的 push 独立运行，PR 仍取消被替代的运行。仅 `main` 的运行通过检查后复用其依赖构建产物 `pol-release-<SHA>`，内含一个同 SHA 的 tar.gz，保留一天。下节说明机器怎样使用这个产物。

## 自动上线和 Actions 回滚

`main` 的 CI 通过后，`Deploy preview` 在预览 runner 上执行。先找 `main` 上最新的已验证提交，再与 live 比祖先关系；等待运行即使按 CI 完成顺序互相替换，留下的一次也按提交选版本。旧提交不会覆盖已包含它的版本。安装或跳过后删除用过的产物，未消费的产物一天后过期。

要上线或回滚到指定提交，在 Actions → Deploy preview → Run workflow 选 `main`，填完整 SHA。在 `main` 之外的提交会被拒绝。机器还留着的发布直接切换，其余用托管 runner 从该提交的树构建。能否重建历史提交取决于其当年的依赖和构建工具仍可用。两条 Actions 路径共用整个 workflow 的并发组；同一把机器锁也用于笔记本上线。若一笔笔记本上线刚好淘汰了手动点选的保留版本，重新发起一次即可按历史版本构建。

摘要包含所选、部署、换下和当前运行的 SHA、冒烟检查、回滚及备份时间。回滚后的运行仍为红。预览 runner 暂时离线时 GitHub 会排队，超出 artifact 的一天保留期需重新构建。停用这个 workflow 同时关闭自动和手动 Actions 入口，笔记本路径仍可用。首发和验收见 [RUNBOOK.md](RUNBOOK.md)。

## 在预览机登记 runner

这项由仓库 owner 或运营者完成。生产在另一台机器，不使用这个 runner。预览 runner 需要 Node 22、GNU tar、`flock` 和 `unzip`，它们用于解包并串行安装。

1. 在预览机创建系统账号 `sudo useradd --system --user-group --create-home --home-dir /var/lib/pol-deploy --shell /usr/sbin/nologin pol-deploy`。核对账号密码锁定、不可登录。
2. 从笔记本的已审查 `main` 检出运行 `deploy/polis.exe.xyz/runner-setup.sh sudoers`。它用 `visudo` 验证后安装固定命令清单。命令清单修改时要重新执行。runner 可安装其写入的发布版服务配置，能给 runner 派任务的人与预览机 root 同属一个信任边界。
3. 无部署运行时，把 `/srv/pol-releases` 内的文件和目录交给 `pol-deploy`，最后才改目录自身的属主。保留 `exedev` 对发布的读取权限，保持 `/srv/pol-data` 的属主。新机器可直接 `sudo install -d -o pol-deploy -g pol-deploy -m 0755 /srv/pol-releases`。
4. 在仓库 Settings → Actions → Runners → New self-hosted runner 选 Linux 和机器架构。按页面下载并核对 SHA-256，在 `/var/lib/pol-deploy/actions-runner` 以 `pol-deploy` 登记。使用页面给的一次性 token，登记参数加 `--name polis --labels polis-preview --no-default-labels --replace`。
5. 在 runner 目录由管理员运行 `sudo ./svc.sh install pol-deploy`、`sudo ./svc.sh start`。按 GitHub 的 Ubuntu 指南配置 needrestart 跳过 runner 服务。验证开机重启后服务仍启用、使用 `pol-deploy`、在仓库页面显示 Idle 且只有 `polis-preview`。
6. 核对仓库已关 fork PR workflows、生产不共用该机器，记录仓库级 runner 的可用访问限制。若机器重建重新执行上面步骤；若只需重新登记，先停卸旧服务并用设置页的移除 token 解除旧登记，再用新 token 登记同名 runner。

## 重置成演练的起点

```bash
deploy/polis.exe.xyz/reset.sh
```

把预览放回升级演练的起点，代码是 `main` 上最新的一份：城刚建好，V0.2 的数据导入完，还没有人迁移。它先核对 HEAD 就是 `origin/main`，停主机，把 `/srv/pol-data` 改名成 `/srv/pol-data.reset-<时间>`（只留最新的一份；`/srv/pol-data` 里还没有 `city.json`，说明上一次已经把城的数据挪开、没跑到建城就停了，这次就不挪、不删，留着上一次挪开的那份），再跑 `deploy.sh --no-rollback`；主机在空目录上启动，新建城，导入 `/srv/pol-upgrade` 里的 V0.2 数据，最后打印导入报告，有失败就以非零退出。

重置时上线**不回滚**：原来在跑的那一份用的是刚挪开的数据，切回它，它会在空目录上另建一个城。所以切过去以后查不过，新的一份照样在跑，`reset.sh` 在打印导入报告以前就以非零退出，倒数第二行是 `preview: unhealthy, and not rolled back, as this run was told (--no-rollback): …`，结果文件里 `state` 是 `no-way-back`、`noRollback` 是 `true`。（`main` 上最新的一份本来就在跑时，说的是 `live already before this run`：同一个提交再上线，本来也不切。）这时看 `journalctl -u pol`，修好以后再跑一次 `reset.sh`。要回到重置以前，就是把挪开的数据放回去再切回原来那一份，由人来做。

`/srv/pol-upgrade`（V0.2 的数据和名册）和演练用的那一层（`pol.service.d/rehearsal.conf`）不动。每次重置，城是新的 did:zu。

测试目录 devplc.zuzalu.ink 一起清空（先备份到那台机器的 `/srv/plc-backups`），所以目录里只有这一轮的城。测试目录是几个测试站共用的：清空以后 polis2.exe.xyz 的城和身份也没了，要另外重置。加 `--keep-directory` 就不动目录；那样城的索引里会留着前几轮的城。

浏览器里上一轮留下的身份不归脚本管：重置以后，在浏览器里清掉 polis.exe.xyz 的网站数据，或者开无痕窗口。

这个脚本只由人手工跑。环境里有 `CI` 或 `GITHUB_ACTIONS`（GitHub Actions 的每个任务里都有，自建的 runner 上也一样），它第一步就退出（`not-under-ci.sh`）；任何 workflow 都不提它。相关回归在 `scripts/reset-guard.test.ts`。

## 测试数据

预览上不放线上的真实数据。`scripts/preview-seed.ts` 造六个测试身份、把城命名为「测试城邦」、写四个测试活动，合并后的人工冒烟测试就用它们。写进去的是普通的签名记录，在 `/srv/pol-data` 里，每次上线都还在。脚本由人在笔记本上跑一次，上线和任何 workflow 都不调用它。

| 名字（登录时填） | 名片上的名字 | 在城里 | 用来 |
|---|---|---|---|
| `test-coordinator` | 测试-协调者 | 居民、协调者 | 准入入城申请，任命策展人，改城的资料和入城方式 |
| `test-curator` | 测试-策展人 | 居民、策展人 | 审核活动 |
| `test-host` | 测试-活动主办 | 居民 | 创建活动，批准报名；四个测试活动是它办的 |
| `test-attendee` | 测试-报名者 | 居民 | 报名活动 |
| `test-applicant` | 测试-待入城 | 已申请，等准入 | 让协调者有一条入城申请可批 |
| `test-visitor` | 测试-访客 | 访客 | 看没入城的人能做什么 |

活动有四个：已通过（有一人报名）、待审核、已拒绝（带理由）、报名需审批（一人已获批准，一人在等）。入城方式是手动（`manual`），所以新建的身份要由协调者准入。

登录：打开 https://polis.exe.xyz/recover ，账号填上表的名字，再粘贴那个身份的恢复密钥。恢复密钥在脚本 `--doc` 写出的文件里，不进仓库，由拿着它的人发给要测试的人。一个身份同一时间最好只给一个人测：用恢复密钥登录会在目录里追加新设备的签名钥匙（满 10 把时淘汰最早的一把），同一身份多人同测仍会互相看到和改动私人同步数据。

```bash
mkdir -p ~/.config/pol
node scripts/preview-seed.ts identities ~/.config/pol/preview-test-identities.json
node scripts/preview-seed.ts seed https://polis.exe.xyz --directory https://devplc.zuzalu.ink \
  --identities ~/.config/pol/preview-test-identities.json --doc ~/.config/pol/preview-test-accounts.md
```

第一条造身份文件（已有就原样读），打印协调者的 DID。城只任命配置里 `appoint` 列出的人做协调者，所以这个 DID 要在 `layer.json` 的 `appoint` 里并且已经上线；没列的话第二条会停下来说明。现在列着的 `did:zu:4bw5f7yb3hbtp3azciwgym62` 就是它。演练那一层（`pol.service.d/rehearsal.conf`）开着时，城的配置来自 `/srv/pol-upgrade/simulate.json`，要列在那里的 `appoint` 里。

再跑一次只补缺的：已经有的记录不重签，测试的人改过的（审核掉的活动、准入了的申请）保持原样。城被重建以后（上一节的重置，或者换了 `/srv/pol-data`）再跑一次，同一批身份和恢复密钥写进新的城。身份文件丢了就得换一批身份：改 `appoint`，原来的名字在旧城里还被旧身份占着，要连城一起重建。

### 在自己的机器上

同一个脚本也能把这套数据写进本地开发的城，身份是各人自己造的一批，和预览上的不相干。`.dev-data/` 不进仓库。

```bash
mkdir -p .dev-data
node scripts/preview-seed.ts identities .dev-data/test-identities.json
```

把打印的 DID 写进 `.dev-data/test-city.json`（一层配置是整项替换，所以把开发城原来的几项也写上）：

```json
{
  "source": "test-data",
  "patches": [
    {
      "op": "config",
      "id": "cities",
      "config": { "keyFile": ".dev-data/city.json", "create": true, "endpoint": "http://localhost:4102", "admit": "open", "appoint": ["<打印的 DID>"] }
    }
  ]
}
```

```bash
npm run dev -- --patch .dev-data/test-city.json
npx vite apps/web --port 4102 --strictPort
node scripts/preview-seed.ts seed http://127.0.0.1:4100 --directory http://127.0.0.1:4101 \
  --identities .dev-data/test-identities.json --doc .dev-data/test-accounts.md --site http://localhost:4102
```

前两条各占一个终端。写完以后在 http://localhost:4102/recover 用 `.dev-data/test-accounts.md` 里的名字和恢复密钥登录。

## 数据备份

`pol-backup.timer` 每天 20:30 UTC 在预览机上运行，缺过一次会在开机后补跑。它在线备份 SQLite，对普通文件复用未变的快照，只留七份。预览的数据包含城钥匙；快照仅数据账号可读。共享测试目录的身份、浏览器钥匙和其他机器的数据不在这里。

### 安装或更新备份

在预览机上，从一份已审查的发布安装固定路径的工具。更新备份代码时重做这一步。

```bash
sudo install -d -o root -g root -m 0755 /usr/local/lib/pol-preview
sudo install -m 0644 /srv/pol/scripts/data-backup.ts /usr/local/lib/pol-preview/data-backup.mts
sudo install -d -o exedev -g exedev -m 0755 /srv/pol-backups
sudo cp /srv/pol/deploy/polis.exe.xyz/pol-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pol-backup.timer
sudo systemctl start pol-backup.service
cat /srv/pol-backups/last.json
```

`last.json` 有最近一次结果、错误和最近一次快照的时间。定时器状态看 `systemctl list-timers pol-backup.timer`，失败细节看 `systemctl status pol-backup.service` 和日志。

### 恢复

先以 `exedev` 在空目录恢复，使用隔离的主机启动并核对城与记录。要替换在线数据时，停主机，移走旧目录保留退路，再把已验证的恢复目录放到 `/srv/pol-data`，然后启动主机。

```bash
tool=/usr/local/lib/pol-preview/data-backup.mts
snapshot=/srv/pol-backups/<UTC 时间>
node "$tool" verify "$snapshot"
node "$tool" restore "$snapshot" <空目录>
```

本地的 `scripts/rehearse-release.sh` 用运行中的主机做快照，在恢复目录起新主机并检查。CI 只覆盖留存、磁盘、切换决策和在线 SQLite 恢复等关键回归。

## 文件怎么送

| 路径 | 缺了 | 缓存 |
|---|---|---|
| `/assets/` | 404，不回首页 | 一年，`immutable`（文件名带哈希） |
| `/market/` | 404 | 每次问 |
| `/sw.js`、`/precache.json` | | 每次问 |
| `/version.json` | 404，不回首页 | 每次问 |
| 其余（首页、`/@名字` 这类页面） | 回首页：先问主机，主机按城的名片填好头部（`/.well-known/pol-head/page`，zumind 0173）；主机 1 秒连不上、3 秒没答完或不是 200，就送磁盘上构建好的 `index.html` | 每次问 |
| `/robots.txt`、`/sitemap.xml` | 主机答；主机不答时 404，不回首页 | 每次问 |

脚本、样式、JSON、主机回答查询的 CBOR（`application/cbor`，`zu-recs` 的记录）和 WebAssembly（`application/wasm`，例如播客的降噪模型，34 MB 在 nginx 默认的压缩等级下传约 13.5 MB）用 gzip 压；按 CID 取的文件和 `zu-diff` 的回答（`application/octet-stream`）不压。三台机器的 `gzip_types` 一样，`scripts/nginx-gzip.test.ts` 卡住。

## 机器上是什么

| 路径 | 由谁答 |
|---|---|
| `/` | nginx 送设备页面（`apps/web` 构建出的 `site/`）；页面本身先问主机，见上表 |
| `/robots.txt`、`/sitemap.xml`、页面头部 | 主机的 `head` 一行（`packages/city-head`）：标题、说明、`og:` 取自城的名片；`layer.json` 写了 `noindex: true`，预览不让搜索引擎收录，`/sitemap.xml` 不列地址 |
| `/.well-known/` | 主机：`pol --profile dev --patch deploy/polis.exe.xyz/layer.json`，systemd 单元 `pol` |
| `/.well-known/pol-near` | 主机的在地传输（`near` 一行）。nginx 把 exe.dev 代理给的 `X-Forwarded-For` 原样转过去：主机凭它的最后一段认设备在哪个网络。`/.well-known/pol-near/_access` 对外是 404，只有本机的中继直接问主机 |
| `/relay`、`/ping` | 在地传输的 iroh 中继：systemd 单元 `pol-iroh-relay`，听 `127.0.0.1:3340`，配置是现在这一份的 `iroh-relay.toml`，每来一个端点先问主机的 `_access` |
| `/directory/…` | 308 到 `https://devplc.zuzalu.ink/…`：2026-11-20 以前构建的页面还问这里，登记的身份照样进测试目录 |

## iroh 中继

`install.sh` 每次都做：`/usr/local/bin/iroh-relay` 不是 1.3.0（设备上 iroh 的版本）就从 GitHub 下载 n0-computer/iroh 的 v1.3.0，按钉死的 SHA-256 核对，对不上就停，不装；每次切换（`activate`）装好单元 `pol-iroh-relay.service`，启用、重启；最后核对 `_access` 拒绝随机端点。

## 网页截图的浏览器

`shot` 一行（`packages/svc-shot`）要无头浏览器；`layer.json` 给它写了 `browser`（`/opt/chrome-headless-shell-linux64/chrome-headless-shell`）和 `"sandbox": true`，交给城开关，默认关（`switch` 的 `offer` 里 `"shot": false`），协调者在大使馆「主机服务」里打开。

`install.sh` 每次装一份新发布都做（切换、回滚不做）：浏览器要的库和字体（`SHELL_PACKAGES`，含中日韩字体）缺哪个就 `apt-get` 装；`/opt/chrome-headless-shell-linux64/.pol-version` 不是钉死的版本和 SHA-256，或者浏览器起不来，就从 Chrome for Testing 下载 `SHELL_VERSION` 的 zip，按 `SHELL_SHA256` 核对，对不上就停，不装，再以 root 拷到那个目录（先删旧的）；都在就什么都不下载。然后让浏览器打印一次 `about:blank`，和主机启动这一行时的检查一样：不带沙箱起不来就停；层里 `sandbox` 是 `true` 时再带沙箱试一次，起不来也停，并说怎么办。沙箱要非特权用户命名空间；exe.dev 的文档没说它的虚拟机给不给，所以在这里查，不猜。试之前，内核若用 AppArmor 挡没有配置文件的程序建用户命名空间（`/proc/sys/kernel/apparmor_restrict_unprivileged_userns` 为 1，Ubuntu 24.04 的默认），先装 `/etc/apparmor.d/pol-chrome-headless-shell`（照 Ubuntu 给 Chrome 的写法，只给这个浏览器 `userns`）并载入；为 0 就跳过。查不过的两条路，由负责人定：在机器上允许（`unshare --user --map-root-user --net --pid --fork true` 能跑就是允许了），或者在 `layer.json` 的 `shot` 一行写 `"sandbox": false`（浏览器出事时能读到 `exedev` 能读的一切，包括预览城的钥匙）。

这几步多了五条 sudo 命令（`browser-clear`、`browser-copy`、`browser-packages`、`browser-apparmor-copy`、`browser-apparmor-load`），runner 的 sudoers 要照新的 `install.sh` 重做一次，自动上线才跑得过 `install.sh allowed`：合并以后，在笔记本上从这次合并的 `main` 检出跑 `deploy/polis.exe.xyz/runner-setup.sh sudoers`。

## 限制

- 2026-11-20 起主机和页面都用测试目录 https://devplc.zuzalu.ink，开发目录 `devdir` 和城的索引这一行关了。原来的目录里的每条操作（`/srv/pol-data/directory.jsonl`，留着没删）那天照原样送进了测试目录，身份都还在。正式目录（plc.zuzalu.ink）不用在这里。
- `layer.json` 关了主机的 dev：不收 did:web:localhost，也没有 .localhost 句柄。
- 主机运营一座城（`cities`）：钥匙在 `/srv/pol-data/city.json`，第一次启动时生成，跨版本保留。准入是 `open`：申请加入就准入，只为预览，正式的城不这样开；这是城的名片上入城方式的初始值，之后协调者在大使馆的「入城」里改。城名 `zutest` 和城任命的第一位协调者写在 `layer.json` 的 `name`、`appoint` 里（zumind 0141）；`appoint` 只任命，从名单里拿掉不会卸任。`name` 只给还没有名字的城起名；城有了名字以后，改名、简介和标志由协调者在大使馆的「城的资料」里改（`pol/card`，城再签一条 `pol/city`）。
