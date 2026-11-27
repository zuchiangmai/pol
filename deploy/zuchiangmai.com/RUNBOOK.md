# 上线当天：V0.3 替掉 V0.2

一次上线，在 https://zuchiangmai.com 上用 pol V0.3 替掉 V0.2。文件和布局见 [README.md](README.md)。每一步后面有「查」：查不过就停在这一步，按「回滚」处理，不往下走。

**开始的条件：负责人明确下令切换**（zumind 0154，负责人 2026-11-20：「没有我的明确指令，禁止切换升级」）。下令之前，只做「前几天」和「上线前：用公开记录空跑一遍」里不改生产机器的步骤；「去还是不去」和以后的步骤都等这道令。

## 谁做什么

| 角色 | 做什么 |
|---|---|
| 负责人 | 下令切换；定日子；答 README 里「要问运营者的」以外的待定项；每个「定不定」点头；发通知 |
| 运营者 | 凡是要生产机器的 SSH、`sudo`、DNS、证书、发布控制器的步骤；填值文件；在自己的机器上跑 `deploy.sh`、`rollback.sh` |
| 开发者（或 agent） | 合并、推送、演练、在预览上验；不碰生产机器，不拿任何生产凭据 |
| 第一位协调者 | 上线后在原来那台设备上升级身份，把 DID 给运营者 |

下文每一步开头的【】写谁在键盘前。

## 前几天

1. 【开发者】要上线的提交合进 main、推送；预览 https://polis.exe.xyz 跑同一个提交至少一天，没有新问题。
   查：`git log -1 origin/main` 就是这个提交；预览首页、`/.well-known/zu-svc` 都 200。
2. 【开发者】在干净的检出里跑 `scripts/rehearse-release.sh`。
   查：最后一行是 `rehearsal passed; nothing left behind`。
3. 【运营者】答 README「要问运营者的」七条，答案交给负责人；照 `values.example.env` 填 `~/.config/pol/zuchiangmai.com.env`。`FIRST_COORDINATOR_DID` 先留空（协调者上线后才有 did:zu）；`V02_IMPORT_KEEP`、`V02_CITY`、`V02_ROSTER` 也先留空（导入在切换之后，见「导入 V0.2 的数据」），三个都空时 `upgrade` 这一行是关着的；`V02_CITY_KEYS`、`V02_SOLA_CRED` 跟着它们，也先留空。`SOLA_INTAKE` 先留空（`sola` 一行关着），导入以后再开，见「Social Layer 的自动收入」。`IROH_RELAY_BIN` 写机器上 V0.2 自己的 iroh-relay（一般是 `/home/<SERVICE_USER>/bin/iroh-relay`），`V02_UNITS` 里要有 `iroh-relay.service`（README「运营者要填的值」）。在自己的机器上准备一份 sibian-os 的检出，切到 V0.2 线上跑的那个提交（`git -C <检出> checkout <提交>`），导出名册要用。
   查：`node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env` 打出渲染好的层，没有报错。
4. 【运营者】确认机器：SSH 进得去、`sudo -n true` 不问密码、服务用户存在、`/srv` 所在的盘空间大于 V0.2 落盘目录的两倍、80 端口没被占（装 nginx 时它的默认站点先起在 80）。
   查：`ssh <PROD_SSH_HOST> 'sudo -n true && df -h /srv && sudo du -sh <V02_DATA_DIR>'`。
5. 【运营者】在自己的机器上跑 `deploy/zuchiangmai.com/deploy.sh --dry-run --first --create-city`，把打出来的每条远端命令交给负责人看一遍。
   查：走完门禁和 `npm run verify`，最后一行是 `dry run: nothing was sent to the machine`。
6. 【负责人】定时间（建议人少的时段），提前一天发下面的通知。

## 上线前：用公开记录空跑一遍

V0.2 把城的公开记录给任何来访的人。拿它们在运营者自己的机器上把导入从头到尾跑一遍，不碰生产机器，不要任何凭据，几天前就能做，可以做几次。【运营者】做，【负责人】一起读报告。

1. 【运营者】在一个新的空目录 `<空跑目录>` 里取公开记录（只 GET，请求之间停 0.3 秒，断线隔一会儿重问；几千条记录要十几分钟）：

   ```sh
   node packages/upgrade/scripts/fetch-public.mjs --origin https://zuchiangmai.com --out <空跑目录>/KEEP
   ```

   查：最后打出的 JSON 里 `lines`、`distinct` 不是 0；`byType` 里有 `ev/event`、`polis/sola` 这些类型；`heldBack` 是 V0.2 不给来访的人看的条数。它只打条数和类型名，不打内容。
   再取花园网站和名片的文件（V0.2 给任何来访的人，按 `/sites/<身份号前 16 位>/<指纹>` 取，核过指纹才写）：

   ```sh
   node packages/upgrade/scripts/fetch-sites.mjs --origin https://zuchiangmai.com --keep <空跑目录>/KEEP
   ```

   查：打出的 JSON 里 `failed`、`mismatched` 是 0；`missing` 是 V0.2 自己也没有的文件。
2. 【运营者】用**现在的** `export-roster.mjs` 导出名册（同「导入 V0.2 的数据」第 2 步，只是 `--keep` 指着 `<空跑目录>/KEEP`）：

   ```sh
   node packages/upgrade/scripts/export-roster.mjs --v02 <sibian-os 检出> --keep <空跑目录>/KEEP --out <空跑目录>/roster.json
   ```

   查：最后一行 JSON 里有 `listed`（日历上的场数）、`defaults`、`trashed`、`sola`。少了哪一样，就是检出的 pol 太旧，先更新。
3. 【运营者】在 `<空跑目录>` 里写一个 `dry.json`（`<空跑目录>` 写绝对路径，`<城号>` 是上一步打出的 `city`；端口挑本机空着的）：

   ```json
   { "source": "public-dry-run", "patches": [
     { "op": "config", "id": "devdir", "config": { "port": 4191, "hostname": "127.0.0.1", "file": "<空跑目录>/directory.jsonl" } },
     { "op": "config", "id": "http", "config": { "port": 4190, "hostname": "127.0.0.1", "origins": [] } },
     { "op": "config", "id": "did", "config": { "data": "<空跑目录>/data", "directory": "http://127.0.0.1:4191", "dev": true } },
     { "op": "config", "id": "records", "config": { "data": "<空跑目录>/data" } },
     { "op": "config", "id": "cities", "config": { "keyFile": "<空跑目录>/city.json", "create": true, "endpoint": "http://127.0.0.1:4190", "admit": "manual" } },
     { "op": "config", "id": "upgrade", "config": { "from": "<空跑目录>/KEEP", "city": "<城号>", "roster": "<空跑目录>/roster.json", "keyFile": "<空跑目录>/city.json" } },
     { "op": "disabled", "id": "upgrade", "disabled": false }
   ] }
   ```

   在检出里起一个一次性的主机（`dev` profile，自带一个本机的目录，城是新建的，数据都在 `<空跑目录>` 里）：

   ```sh
   npm run pol -- --profile dev --patch <空跑目录>/dry.json
   ```

   等日志里出现 `[upgrade] V0.2: …` 那一行，另开一个终端取报告，再按 Ctrl-C 停下：

   ```sh
   curl -s http://127.0.0.1:4190/.well-known/pol-upgrade/report > <空跑目录>/report.json
   ```

4. 【负责人、运营者】照「导入 V0.2 的数据」第 5 步的表读 `report.json`。公开记录跑出来，下面这几样应当已经和当天一样：`as.listedKnown`、`defaultsKnown`、`skips.known` 是 `true`；`as.listed` 等于这一天 V0.2 日历上的场数；`as.failed`、`archived.failed`、`skips.failed` 是 0；`refused` 空。`withheld` 比当天少（不公开的本来就取不到），`files.stored` 是 0（文件没取）。
5. 【运营者】用完把 `<空跑目录>` 整个删掉。它不是备份，当天的导入不用它。

空跑看不到的：V0.2 不给来访的人看的记录（不公开的素材、封给自己的、暂扣的分数），V0.2 存的文件（图片、录音），V0.2 服务器的钥匙和它在 Social Layer 的登录。这几样只有当天在 V0.2 落盘目录的副本上才跑得到（`deploy.sh --import-dry-run`）。

## 去还是不去（上线前一小时）

全部是「是」才上线，有一条「否」就改天：

- 负责人明确下令切换。
- 预览上同一个提交没有未解决的问题；演练通过。
- dry run 的输出负责人看过、点了头。
- 正式目录 `<DID_DIRECTORY>` 能访问：`curl -fsS <DID_DIRECTORY>/` 有回应。
- 运营者手里有：SSH、`sudo`、前端代理或 DNS 的控制台，回滚要用的就是这些。
- V0.2 的发布控制器停了（它的定时器和事件桥）。它不在负责人自己的机器上，要找那台机器的主人停（README「只读查到的」）；停不了时，切换前后不往 V0.2 的 `main` 合并：它只在有新的 V0.2 发布、两台节点又都还是上一版时才发布。
- 通知发了。

## 当天

1. 【运营者，或控制器那台机器的主人】停 V0.2 的发布控制器（`sibian-release.timer` 和唤醒它的路径单元，照 sibian-os 的 `docs/agents/release.md`）。
   查：`systemctl list-timers | grep sibian-release` 没有在等的；控制器的日志里没有正在跑的发布。
2. 【运营者】从 V0.2 那台机器把落盘目录整个拷一份到机器外（第二份，和第 4 步机器上的那份分开放）：`rsync -a --rsync-path="sudo rsync" <PROD_SSH_HOST>:<V02_DATA_DIR>/ <本地目录>/`（SSH 用户不一定读得到 V0.2 的目录，所以远端用 `sudo rsync`）。V0.2 还在跑，这一份只作额外保险，以第 4 步停机后的那份为准。
   查：本地目录里有 `did/witness.key`、`did/city.key`。
3. 【运营者】上线：

   ```sh
   deploy/zuchiangmai.com/deploy.sh --first --create-city
   ```

   它依次做的事和每一处会停下来的地方写在 `deploy.sh` 开头。到「stop V0.2 and back up its data」为止，V0.2 一直在答话；从这一步起到切换完，城邦打不开（几分钟，主要是备份的时间）。
   查（脚本自己查，每一步打出来）：
   - 「make the city」打出 `the city: did:zu:…`：记下这个城的 DID，交给负责人。
   - 「smoke check … on the side port」以 `the new release passed on the side port` 结束。
   - 「stop V0.2 and back up its data」打出 `V0.2's data is backed up in /srv/pol-backups/v02-…`：记下这个目录。
   - 「Node, nginx, iroh-relay and the release's dependencies」打出 `iroh-relay 1.3.0 is at …`、`… copied from …` 或 `… installed at /usr/local/bin/iroh-relay` 之一。
   - 「smoke check on the live port」每行 `ok`，其中一行是 `ok   the page's head is the city's card: "<城名>", indexed; …`（城取消公开时是 `noindex`），一行是 `ok   pol-iroh-relay is running; the pass says false for an endpoint nobody holds`；最后 `page 200`、`zu-svc 200`、`… is live at https://zuchiangmai.com`。
   停在「make the city」以后、切换以前（侧端口冒烟失败之类）：V0.2 还在答话，城已经建好（`/srv/pol-data/city.json`）。修好、提交、推送后重跑时**去掉 `--create-city`**，只用 `deploy.sh --first`：脚本不会第二次建城，带着它会被拒。
3a. 【运营者】再亲手看一眼在地传输的中继（脚本查过一遍，这里是人眼核对）：
   `ssh <PROD_SSH_HOST> 'systemctl --no-pager status pol-iroh-relay; curl -sS -X POST -H "X-Iroh-NodeId: $(od -An -N32 -tx1 /dev/urandom | tr -d " \n")" http://127.0.0.1:4100/.well-known/pol-near/_access; echo'`
   查：`active (running)`，V0.2 的 `iroh-relay.service` 是 `inactive`、`disabled`（`systemctl is-enabled iroh-relay`）；`_access` 对一个随机的端点答 `false`。从外面问 `https://zuchiangmai.com/.well-known/pol-near/_access` 是 404。
4. 【运营者】核对备份，把它拷出机器：
   `ssh <PROD_SSH_HOST> sudo bash /srv/pol/deploy/zuchiangmai.com/backup.sh --verify /srv/pol-backups/v02-<时间> <V02_DATA_DIR>`，再拷到机器外：`rsync -a --rsync-path="sudo rsync" <PROD_SSH_HOST>:/srv/pol-backups/v02-<时间>/ <本地副本>/`（备份归 root、`0700`，只有 `sudo` 读得到；V0.2 的数据在它的 `data/` 下）。
   查：打出 `matches its manifest` 和 `is unchanged since the backup`。
4a. 【运营者、负责人】导入 V0.2 的数据，照下一节「导入 V0.2 的数据」做完再往下走。导入以前不发「已完成」通知：居民先打开也不要紧（他的设备上的升级会等城签了名册再转记录），但城还不认他的旧身份。
5. 【负责人】用一台装过 V0.2 的设备打开 https://zuchiangmai.com。
   查：先短暂看到旧页面，随后自己重新载入成新版；新版提示升级；升级后身份在，`/@名字` 打得开。用一台没打开过的设备（或无痕窗口）再打开一次，首页直接是新版。
6. 【负责人】断网再打开一次（本地优先，zumind 0143）。
   查：页面照样打开，看得到上次的内容。
7. 【第一位协调者】在原来那台设备上升级（或新建）身份，把 did:zu 发给运营者。
8. 【运营者】把它写进值文件的 `FIRST_COORDINATOR_DID`，然后：

   ```sh
   deploy/zuchiangmai.com/deploy.sh --layer-only
   ```

   查：最后的冒烟每行 `ok`。协调者在页面上申请入城后，城自动准入并任命他（几秒内）；协调者在管城的页面里看得到自己是协调者。
8a. 【第一位协调者】核对默认安装。城的默认应用是城签的 `app/default` 记录（`packages/device/src/market.ts`），每台设备开机约两秒后照着装上，没有身份的访客也一样。导入时城已经照 V0.2 自带的默认应用签好了 pol 也有的那几个（报告的 `defaults`，见「导入 V0.2 的数据」第 5 步），不用再一个个设。
   查：工坊「已装」里出现「本城默认」一组，报告 `defaults` 里的应用都在；用无痕窗口打开一场活动的地址 `https://zuchiangmai.com/events/<一场>`，几秒内看到这一场。**花园**随 pol 默认安装（它的清单写了 `default`，V0.2 的 `/@名字` 人人都看得到），城不用签。报告的 `defaults` 里没有 **布告栏**（`bulletin`）时，协调者照旧手动设：在「工坊」点进应用页 → 右上角「⋯」→「设为默认安装」；设完打开 `https://zuchiangmai.com/@<协调者的名字>` 看到花园的个人页。
9. 【运营者】看一小时：`ssh <PROD_SSH_HOST> 'journalctl -u pol -u pol-iroh-relay -f'` 和 nginx 的 `error.log`。
   查：没有反复重启（`systemctl show pol pol-iroh-relay -p NRestarts` 都是 0），没有成片的 5xx。
10. 【负责人】发「已完成」通知（下面那段的最后一句换成「已经升级完成」）。

## 导入 V0.2 的数据

把 V0.2 城里的记录封存到 V0.3、签名册、让居民升级后拿回身份和角色（`packages/upgrade/README.md`）。只往 `/srv/pol-data` 里加城签的记录：`v02/record`（原样封存）、`v02/roster`、`v02-<类>/<种>`（城对封存的读法：V0.2 第二天显示的样子；类型是它代表的记录的类型在类前面加 `v02-`，如 `v02-ev/event`，zumind 0159）、`pol/city`（城还没有名字时）、`app/default`（V0.2 的默认应用）、`sola/skip`（V0.2 的审核人删掉、跳过的 Social Layer 活动），和居民来升级时的 `v02/link`、准入、角色（`city/role`）。不进记录、只进主机自己的数据目录的两样：城的 API 密钥（V0.2 的 `cities/<城号>.json`，进 `svc-keys/<城的 DID>.json`）和城在 Social Layer 的登录（V0.2 的 `sola/<城号>.cred.json`，进 `sola/<城的 DID>.json`），各由一个值打开（`V02_CITY_KEYS`、`V02_SOLA_CRED`），只在 V0.3 这边还没有时带过来，协调者以后在 V0.3 里换的不会被盖掉，报告里只写带没带（`serviceKeys`、`solaLogin`），不写钥匙。V0.2 的落盘目录和它的备份只读，从不写。

第二天早上居民看到的：V0.2 当天显示的都在——日历上的活动（连同 Social Layer 收进来的）、告示、素材、名片、报名，标着「旧版」、只读，谁都改不了，直到作者自己升级、由他的设备重签，那一条就换成他签的、能改了。城不替任何人签他自己的东西。

1. 【运营者】备份已经有了：当天第 3 步 `deploy.sh --first` 打出的 `/srv/pol-backups/v02-<时间>`，第 4 步核对过、拷到了机器外的 `<本地副本>`。
   查：第 4 步打出过 `matches its manifest` 和 `is unchanged since the backup`。
2. 【运营者】在自己的机器上，用 V0.2 自己的代码导出名册（只读本地副本）：

   ```sh
   node packages/upgrade/scripts/export-roster.mjs --v02 <sibian-os 检出> --keep <本地副本>/data --out roster.json
   ```

   `<本地副本>` 是当天第 4 步拷出来的备份，V0.2 的数据在它的 `data/` 下；指着备份目录本身，它说 `the data holds 0 cities`。
   落盘目录里不止一座城时，它列出各城，加 `--city <城号>` 再跑。
   **必须用这一次上线的 pol 检出里的 `export-roster.mjs`。** 旧版本导出的名册没有 `listed`、`defaults`、`trashed`、`sola`：导入照样跑，可日历上一场活动都不列（城的读法里活动一律 `listed: false`），默认应用一个都不设，删掉的 Social Layer 活动会被自动收入收回来。报告里看得出来：`as.listedKnown`、`defaultsKnown`、`skips.known` 是 `false`。手上的 `roster.json` 是以前导出的，重做这一步。
   查：最后一行 JSON 的 `name` 是城的名字；`members` 和 V0.2 城里的居民数一样；`roles` 里协调者、策展人的人数对；`notTaken`（V0.2 自己也不收的）只有几条；`items` 有素材的件数；`listed` 是这一天 V0.2 日历上的场数（负责人在 V0.2 的活动页上数一遍，或拿上线前空跑的那个数对）；`defaults`、`trashed`、`sola` 都在。把 `city` 记下，就是 `V02_CITY`。
3. 【运营者】把导入用的副本和名册放到机器上，给服务用户读（只拷记录、文件和 did:webvh 的见证，不拷 V0.2 的钥匙）：

   ```sh
   ssh <PROD_SSH_HOST> 'sudo mkdir -p /srv/pol-upgrade/v02 && sudo rsync -a --include="*.jsonl" --include="files/***" --include="sites/***" --include="did/" --include="did/*.witness.json" --include="did/*.log.jsonl" --exclude="*" /srv/pol-backups/v02-<时间>/data/ /srv/pol-upgrade/v02/'
   scp roster.json <PROD_SSH_HOST>:/tmp/roster.json
   ssh <PROD_SSH_HOST> 'sudo mv /tmp/roster.json /srv/pol-upgrade/roster.json && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade && sudo chmod -R go-rwx /srv/pol-upgrade'
   ```

   值文件里写上 `V02_IMPORT_KEEP=/srv/pol-upgrade/v02`、`V02_CITY=<城号>`、`V02_ROSTER=/srv/pol-upgrade/roster.json`。

   城的 API 密钥和 Social Layer 登录另放一处，只给服务用户读（上面那份副本里没有它们；`<城号>` 就是 `V02_CITY`）：

   ```sh
   ssh <PROD_SSH_HOST> 'sudo install -d -m 0700 /srv/pol-upgrade/secrets && sudo install -m 0600 /srv/pol-backups/v02-<时间>/data/cities/<城号>.json /srv/pol-upgrade/secrets/city-keys.json && sudo install -m 0600 /srv/pol-backups/v02-<时间>/data/sola/<城号>.cred.json /srv/pol-upgrade/secrets/sola.cred.json && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade/secrets'
   ```

   值文件里再写 `V02_CITY_KEYS=/srv/pol-upgrade/secrets/city-keys.json`、`V02_SOLA_CRED=/srv/pol-upgrade/secrets/sola.cred.json`。V0.2 没存哪一个（城没配过钥匙、没登录过 Social Layer），就不拷那一个，值留空。两个值只在三个 `V02_` 都填了时才收；写了的文件不在，`upgrade` 一行启动时就报错（`upgrade: no V0.2 city key file at …`），不往下导。
   V0.2 运营者替人预备的花园不在 V0.2 的数据里，在 `site.service` 的 `SIBIAN_PREPARED_GARDENS` 指的目录（2026-11 是 `/var/lib/sibian-prepared-gardens/batch-e413a840/manifests`，先查一遍）。拷到 `/srv/pol-upgrade/prepared`：

   ```sh
   ssh <PROD_SSH_HOST> 'systemctl show site.service -p Environment | tr " " "\n" | grep SIBIAN_PREPARED_GARDENS'
   ssh <PROD_SSH_HOST> 'sudo install -d -m 0700 /srv/pol-upgrade/prepared && sudo cp -p <上面那个目录>/*.json /srv/pol-upgrade/prepared/ && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade/prepared'
   ```

   值文件里写 `V02_PREPARED=/srv/pol-upgrade/prepared`。不填，V0.2 在 `/@<号>/` 显示的预备花园带不过来，那些地址打不开；填了而目录不在，导入报错不往下走。导入报告的 `prepared` 写读到、带过来、本人自己的花园在后所以不带的（`ownFirst`，V0.2 也不显示它们）、存进主机数据目录 `upgrade/prepared/` 的（`kept`，每个读得出的都存）、拒收各几个。
   源是备份里的 `data/`：备份目录本身只有 `data/`、`MANIFEST.sha256`、`ABOUT`，从它拷，`--exclude="*"` 会把 `data/` 整个排除，什么也拷不过来。
   查：`ssh <PROD_SSH_HOST> 'sudo ls /srv/pol-upgrade/v02 /srv/pol-upgrade/v02/did'` 里有 V0.2 的 `*.jsonl` 和 `did/*.witness.json`，没有 `witness.key`、`city.key`；`ssh <PROD_SSH_HOST> 'sudo ls -l /srv/pol-upgrade/secrets'` 里两个文件都是 `-rw-------`、归服务用户；`node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env | grep -A8 '"upgrade"'` 打出这三个值，`keys`、`sola`、`prepared` 是上面三个路径。
4. 【运营者】先在数据的副本上演一遍：

   ```sh
   deploy/zuchiangmai.com/deploy.sh --import-dry-run
   ```

   线上这一份发布在侧端口、在 `/srv/pol-data` 的副本上跑一次导入，打出 `[upgrade]` 的日志和报告，报告存在值文件旁边（默认 `~/.config/pol/`）的 `upgrade-report.<时间>.json`，不放进检出（检出里多一个文件，下一次 `deploy.sh` 的门禁就不让过），副本随后删掉。线上的数据不动。
5. 【负责人、运营者】两个人一起读报告，按下表定去不去：

   | 报告里的 | 去 | 不去（先查清楚） |
   |---|---|---|
   | `refused`（V0.2 的规矩下验不过的行） | 空，或每一条都说得清（比如断电写坏的半行） | 有说不清的 |
   | `archived.failed`、`files.failed` | 都是 0 | 不是 0 |
   | `archived.signed` | 和 `records` 减去 `withheld` 各项之和相等 | 不等 |
   | `withheld`（不公开、不封存的）：`self`、`held`、`private`、`dropped` | 和 V0.2 里的大致对得上（封给自己的、暂扣的分数、不公开和删掉的素材） | 明显多出一截 |
   | `withheld.undecided`、`leftOut.undecided` | 0 | 不是 0：名册是旧的导出，重做第 2 步 |
   | `itemVerdicts` | `true` | `false`：同上 |
   | `leftOut`、`left`（不转给作者重签的素材：`hidden`、`private`、`dropped`） | 每一件都是 V0.2 里确实隐藏、不公开、删掉的 | 有一件在 V0.2 里看得到 |
   | `roster` | `signed` | `failed` |
   | `name` | `signed`，或 `kept`（运营者在 `cities` 一行写了名字） | `none` |
   | `people` | 人数是名册成员加写过公开记录的人；名册上的人的 `roles` 和 V0.2 一样 | 少了人、角色不对 |
   | `as.listedKnown`、`defaultsKnown`、`skips.known` | 都是 `true` | 有 `false`：名册是旧版本导出的，用现在的 `export-roster.mjs` 重做第 2 步 |
   | `as.listed`（城的读法里上日历的活动） | 等于这一天 V0.2 日历上的场数（第 2 步打出的 `listed`） | 不等 |
   | `as.failed` | 0 | 不是 0 |
   | `as.byType` | 每一类的条数说得通：`ev/event` 大致是 `listed` 加上取消了的、不在日历上的；`site/card` 大致是写过名字的人数 | 某一类是 0 而 V0.2 里明明有 |
   | `defaults`（城签成默认安装的应用）、`defaultsNone`（V0.2 默认装着、pol 没有的） | `defaults` 里有 `events`；`defaultsNone` 是大厅、身份、服务这些外壳自己做的 | `defaults` 是空的 |
   | `cityNotCarried`（V0.2 的城说过、V0.3 没处放的：`about`、`logo`、`home`、`open`） | 负责人知道这几样不搬（城的介绍、标志只在封存里） | 负责人要它们在 V0.3 里显示：先定怎么放 |
   | `skips`（城替 V0.2 的审核人签的 Social Layer 跳过：删掉的 `deleted`、跳过的 `skipped`、其中连系列一起的 `series`） | `failed` 是 0；`deleted` 和 V0.2 策展里删掉的、从 Social Layer 收进来的场数对得上 | `failed` 不是 0 |
   | `serviceKeys`（城的 API 密钥：`ai` 是 V0.2 的 DeepSeek，`stt` 是 Soniox，`openrouter` 是画纪念章的 `art`，`justoneapi` 还没有服务读，先存着）每一项 `carried`（带过来了）、`kept`（V0.3 这边已经有一把，没动）、`none`（V0.2 没有） | V0.2 大使馆里配过的那几把是 `carried` 或 `kept` | `null`（没写 `V02_CITY_KEYS`），或 V0.2 配过的一把是 `none` |
   | `solaLogin`（城在 Social Layer 的登录） | `carried` 或 `kept` | `null`（没写 `V02_SOLA_CRED`），而 V0.2 登录过 |

   查：负责人点头，说「去」。
6. 【运营者】真的导入：值文件就是第 3 步填好的那份，

   ```sh
   deploy/zuchiangmai.com/deploy.sh --layer-only
   ```

   查：`curl -s https://zuchiangmai.com/.well-known/pol-upgrade/report` 的 `records`、`archived.signed`、`withheld`、`leftOut`、`as.listed`、`defaults`、`skips` 和演练的那份一样（第一次跑，`archived.same` 是 0）。日志里 `[upgrade] V0.2: …`。以后主机每次启动都会再读一遍，签的是 0（`archived.same` 等于上一次的 `signed`，`as.same` 等于上一次的 `as.signed`，`skips.same` 等于上一次的 `skips.signed`）。
   查：用无痕窗口打开 https://zuchiangmai.com 的活动日历，场数和 V0.2 这一天的一样，每一场标着「旧版」。
   查：报告的 `serviceKeys`、`solaLogin` 和演练的那份一样。第一位协调者升级、拿回角色以后，在大使馆「城的根基」的「API 密钥」里，DeepSeek、Soniox 每一把按「检测」，标记是「可用」（「密钥无效」「余额已用完」：到服务商那边查这把钥匙，或者协调者在这里「更换」）。OpenRouter 那把（`art`）大使馆还没有那一格，看主机的日志：`ssh <PROD_SSH_HOST> 'sudo journalctl -u pol --since "10 min ago" | grep -E "\[art\]|OpenRouter"'` 里没有 `OpenRouter answered 401`、`answered 402`、`could not be reached`，也没有 `no key in OPENROUTER_API_KEY`（主机加载 `art` 时就问一次，以后每小时一次）；策展 → Social Layer 写着已登录，账户是 V0.2 登录的那一个。
7. 【负责人】告诉居民（下面「通知居民的话」的升级那一段）：用原来那台设备（V0.2 里用的浏览器）打开 zuchiangmai.com，按「升级」；升级完在「护照」里申请入城，城照名册自动准入，原来的协调者、策展人、邀请人角色几秒内回来。他在 V0.2 写的告示、活动、报名、素材、名片由他自己的设备重签；指着别人的（报名别人的活动、评别人的素材）等那个人也升级了再补上，每次打开页面都会补。
   查：一位居民升级后，`curl -s https://zuchiangmai.com/.well-known/pol-upgrade/link/<他的 V0.2 身份号>` 是 `{"state":"linked",…}`；是 `refused` 的，`code` 说明为什么（`packages/upgrade/README.md`「升级的回答」，比如 `key-not-current`：他用的是换钥匙以前的旧设备，要换现在那台）。

8. 【运营者】名册或副本后来改了（比如第 2 步先用了旧的导出，或者负责人发现名册上少了人，重新导出了）：把新的 `roster.json` 照第 3 步放到机器上原来的路径，再 `deploy/zuchiangmai.com/deploy.sh --layer-only`（主机重启，导入再跑一遍）。
   查：新的报告里 `archived.signed` 是 0（封存不变）；`as.signed` 是这一次变了的条数（同一个键上换成新的），`as.stale` 是以前签过、这一次没算出来的（留着不删）；`as.old` 四个数都是 0（正式站第一次导入就是新类型，没有旧的 `v02/as` 要搬）；`as.listedKnown`、`defaultsKnown`、`skips.known` 是 `true`。已经准入的人不受影响；名册上新加的人下次申请入城时准入。

导入的回滚：导入只往 `/srv/pol-data` 加城签的记录（和主机自己的 `svc-keys/`、`sola/` 里带过来的钥匙、登录），V0.2 的数据从没被写过，回 V0.2（`rollback.sh --to-v02`）照旧。只想停下导入：把值文件里五个 `V02_`（`V02_IMPORT_KEEP`、`V02_CITY`、`V02_ROSTER`、`V02_CITY_KEYS`、`V02_SOLA_CRED`）清空，`deploy.sh --layer-only`，`upgrade` 这一行就关了，不再准入新来的人；已经签了的记录不删（记录只追加），留着无害。导入的副本 `/srv/pol-upgrade` 等 V0.3 稳定后再删（**待负责人定**）；除了 `secrets/` 里的城的 API 密钥和 Social Layer 登录，里面没有钥匙。`secrets/` 在报告是 `carried` 或 `kept` 以后就可以删：主机每次启动看到 V0.3 已有，就不再读它带过来的东西；删了以后把 `V02_CITY_KEYS`、`V02_SOLA_CRED` 清空再 `deploy.sh --layer-only`，不然 `upgrade` 一行启动时报文件不在。

## Social Layer 的自动收入

V0.2 的服务器每 10 分钟把一个订着的 Social Layer 组的新活动收进城的日历（`SOCIAL-LAYER.md`「自动收入」）。V0.3 里这件事由城的主机做（`packages/host` 的 `sola-intake.ts`），以城的名义签；可它只认**签的时候在任**的协调者、策展人签的授权（`sola/auto`）和订阅（`sola/follow`）（zumind 0152），封存里 V0.2 的那几条不算。所以切换以后到下面第 2 步（或第 3 步）做完以前，Social Layer 上的新活动不进日历；V0.2 已经收进来的照旧在日历上（旧版）。

1. 【运营者】导入做完以后，值文件里写 `SOLA_INTAKE=on`，`deploy/zuchiangmai.com/deploy.sh --layer-only`。`sola` 一行开了，自动收入跟着开；它读 Social Layer 的公开列表，不要钥匙。侧端口和 `--import-dry-run` 用的是数据的副本，那几份不收（`render-layer.ts` 在 `--data` 时关掉）。
   查：`ssh <PROD_SSH_HOST> 'journalctl -u pol --since -5min'` 里没有 `[sola]` 的报错；渲染好的层里 `"id": "sola"` 的 `auto` 是 `true`。
2. 【负责人】等开启自动收入的那位、订了这个组的那位升级、入城、拿回角色（他们在 V0.2 签的授权、订阅由他们自己的设备重签，`packages/upgrade/README.md`「每一类」）。两条可能是两个人签的，两个人都要来。这两条只认签的时候在任的人签的，所以他的设备升级时先把它们留着不签，等城恢复了他的角色才签（`packages/upgrade/README.md`「设备一面」第 5 步）：城一恢复角色，开着的页面当场签；页面没开着的，下次打开时签。不用谁去策展里重新打开。来了以后一轮之内（10 分钟）自动收入自己接着跑，组、起始日期、每周重复的收不收、标签和 V0.2 一样。
   查：`curl -s https://zuchiangmai.com/.well-known/pol-upgrade/report` 的 `people` 里他们那一行的 `did` 不是 `null`、`office` 是 0（不是 0：他还没拿回角色，或者拿回以后还没打开过页面）；策展 → Social Layer →「收入」里这个组写「自 某日 起」、小标记是「已同步」。头几轮城把 V0.2 收过的那些活动以自己的名义重签一遍（一轮最多 60 场），日历上的场数不变（旧版那一条让位给城签的同一场）。
   收完以后会变的：这些场不再标「旧版」，可以报名、可以由在任的人管理；V0.2 的旧活动链接、V0.2 里的报名、放进这一场的档案和录音都跟到城签的这一条上。**不要为了「试一下」把授权关掉**：关掉以后城收的这些场等审核，从日历上下来，重新打开才回来。
3. 【任何一位协调者或策展人】那一位一直不来升级、或者已经卸任（名册上没有他的角色，城不会还给他，报告里他那一行的 `office` 一直不是 0）：自己在 策展 → Social Layer →「收入」里订这个组、打开「自动收入」（起始日期写 V0.2 原来的那一天，每周重复、标签照原来的）。打开的人以后卸任，自动收入照旧跑，直到在任的人关掉它。
   查：同上。
4. 发出去（城通过的活动也发到 Social Layer）：V0.2 在 Social Layer 的登录由导入带过来（写了 `V02_SOLA_CRED`，报告 `solaLogin` 是 `carried`），`sola` 一行开着就用它；没带过来、或者 Social Layer 不认了（策展里写登录失效），协调者在策展里重新登录一次。连着哪个组（`sola/bind`）由连它的协调者升级后重签。V0.2 发出去过哪些场次记在它服务器的 `sola/` 下，不在记录里，导入不读；所以**从 V0.2 来的活动（封存着的，和作者升级后重签的），设备不会自己再发一遍**，免得那个组里同一场出现两份。在 V0.3 里新办的活动照常自己发。从 V0.2 来的某一场确实没发过、现在要发：协调者或策展人在策展里点这一场的「重新发送」，发过这一次以后它的改动、取消照常跟过去。这一场在 V0.2 时已经发过、后来在 V0.3 里改了时间地点的：到 Social Layer 上手工改，或者先在那边删掉旧的再点「重新发送」。

## 以后每次上线

【运营者】`deploy/zuchiangmai.com/deploy.sh`（不带 `--first`、`--create-city`）。先 `--dry-run`。查的和当天第 3 步一样。配置变了、代码没变：改值文件，`deploy.sh --layer-only`。

搜索引擎拿到的标题和说明（README「搜索引擎和链接预览」）由协调者在大使馆「城的资料」里改，不用上线。上线后从外面核对一次：`node scripts/release-smoke.ts head https://zuchiangmai.com`。它说首页的标题是「Polis」，就是页面没经过主机：看 `journalctl -u pol` 里 `head` 一行有没有起来（读不到 `site/index.html` 会有警告），再看 nginx 的 `error.log` 里 `pol-head/page` 是不是超时或连不上。

`/srv/pol-data` 每天自动做一份快照（`pol-backup.timer`，21:00 UTC，留七份在 `/srv/pol-snapshots`），由 `deploy.sh` 在切换时装好；怎么查、怎么恢复见 README「备份」。这几份和数据在同一台机器上：推到机器外要值文件里的 `BACKUP_OFFSITE`，**推到哪里由负责人定**，没定之前空着。快照里有城的钥匙 `city.json`，丢了城就再也签不了名，按密钥保管。

上线以后第一次启动，主机的目录（`catalog.sqlite`）换了格式，要从每个人的库重新填一遍（几十位居民几秒；`journalctl -u pol` 每 5 秒说一次进度）；侧端口的冒烟和切换后的检查各等主机最多 15 分钟，每 15 秒打一行在等什么。以后的启动只补目录缺的。

## 回滚

触发（任何一条，就回滚，不现场修）：

- `deploy.sh` 在切换后的冒烟或公网检查失败；
- 切换后十五分钟内：首页或 `/.well-known/zu-svc` 不是 200，`pol` 反复重启，或成片的 5xx；
- 装过 V0.2 的设备升级后身份不见了，或 V0.2 的数据读不出来（这时**不要**让更多人打开：先回滚，再查）；
- 负责人判断要回。

怎么回：

| 情况 | 【运营者】跑 | 结果 |
|---|---|---|
| 新的一份 V0.3 有问题，上一份 V0.3 是好的 | `deploy/zuchiangmai.com/rollback.sh` | `/srv/pol` 换回上一份，主机和 iroh 中继重启（中继读那一份的配置），冒烟。数据不动 |
| 第一次上线就有问题，要回 V0.2 | `deploy/zuchiangmai.com/rollback.sh --to-v02` | pol、它的 iroh 中继和 nginx 站点停下，V0.2 的单元（含它自己的 `iroh-relay.service`，同一个端口）重新启用、启动，在它自己的落盘目录上照切换时的样子跑 |

都先跑一遍 `--dry-run` 看命令。退回目录换格式（`catalog.sqlite` 第 3 版）之前的一份，旧主机认不得新的目录，启动时从每个人的库整个重填（几十位居民几秒，人多了按分钟算），再上新的一份时又重填一次；数据都在各人的库里，不丢。回 V0.2 之后：重新启用 V0.2 的发布控制器（第 1 步的反面）；V0.3 在 `/srv/pol-data` 里收下的东西还在，不丢，V0.2 看不到；设备上 V0.2 的 IndexedDB 一直没被删，浏览器会装回 V0.2 的 service worker。

V0.2 的落盘目录本身坏了（切换时只读过它，正常不会）：停 V0.2，`backup.sh --restore-to /srv/pol-backups/v02-<时间> <空目录>`，把空目录换到 `<V02_DATA_DIR>` 的位置，再启动。

回滚以后：【负责人】发通知说明暂时回到旧版；【开发者】在预览上复现、修好，重新走「前几天」。

## 通知居民的话

> 城邦将在 <日期> <时间>（<时区>）升级到新版，期间大约 <分钟数> 分钟打不开。升级后，请用你原来在城邦里用的那台设备（同一个浏览器）打开 zuchiangmai.com，按「升级」把身份升级过来，然后在「护照」里申请入城：城会认出你，原来的角色也会回来。你在旧版写的告示、活动、素材由你自己的设备重新签上；你的身份和记录在你自己的设备上，升级不会删除它们。如果你换过钥匙，请用换了以后的那台设备。旧版的邀请链接、活动链接会失效，需要的请重新索取。有问题请找 <联系人或渠道>。
