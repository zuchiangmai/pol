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

只送已提交的 HEAD。每次上线放进 `/srv/pol-releases/<提交>`，`/srv/pol` 指向当前这一份；`/srv/pol-data` 跨版本保留。

新一份的 `site/assets/` 里另外放上一份自己构建的文件（照它的 `precache.json`，只往回一份）：上线前打开的页面还会要它那一版的脚本。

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

`deploy.sh` 每次都做：`/usr/local/bin/iroh-relay` 不是 1.3.0（设备上 iroh 的版本）就从 GitHub 下载 n0-computer/iroh 的 v1.3.0，按钉死的 SHA-256 核对，对不上就停，不装；装好单元 `pol-iroh-relay.service`，启用、重启；最后问一次 `_access`，对一个随机的端点应当答 `false`。

## 限制

- 2026-11-20 起主机和页面都用测试目录 https://devplc.zuzalu.ink，开发目录 `devdir` 和城的索引这一行关了。原来的目录里的每条操作（`/srv/pol-data/directory.jsonl`，留着没删）那天照原样送进了测试目录，身份都还在。正式目录（plc.zuzalu.ink）不用在这里。
- `layer.json` 关了主机的 dev：不收 did:web:localhost，也没有 .localhost 句柄。
- 主机运营一座城（`cities`）：钥匙在 `/srv/pol-data/city.json`，第一次启动时生成，跨版本保留。准入是 `open`：申请加入就准入，只为预览，正式的城不这样开；这是城的名片上入城方式的初始值，之后协调者在大使馆的「入城」里改。城名 `zutest` 和城任命的第一位协调者写在 `layer.json` 的 `name`、`appoint` 里（zumind 0141）；`appoint` 只任命，从名单里拿掉不会卸任。`name` 只给还没有名字的城起名；城有了名字以后，改名、简介和标志由协调者在大使馆的「城的资料」里改（`pol/card`，城再签一条 `pol/city`）。
