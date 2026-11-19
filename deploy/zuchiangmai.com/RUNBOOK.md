# 上线当天：V0.3 替掉 V0.2

一次上线，在 https://zuchiangmai.com 上用 pol V0.3 替掉 V0.2。文件和布局见 [README.md](README.md)。每一步后面有「查」：查不过就停在这一步，按「回滚」处理，不往下走。

## 谁做什么

| 角色 | 做什么 |
|---|---|
| 负责人 | 定日子；答 README 里「要问运营者的」以外的待定项；每个「定不定」点头；发通知 |
| 运营者 | 凡是要生产机器的 SSH、`sudo`、DNS、证书、发布控制器的步骤；填值文件；在自己的机器上跑 `deploy.sh`、`rollback.sh` |
| 开发者（或 agent） | 合并、推送、演练、在预览上验；不碰生产机器，不拿任何生产凭据 |
| 第一位协调者 | 上线后在原来那台设备上升级身份，把 DID 给运营者 |

下文每一步开头的【】写谁在键盘前。

## 前几天

1. 【开发者】要上线的提交合进 main、推送；预览 https://polis.exe.xyz 跑同一个提交至少一天，没有新问题。
   查：`git log -1 origin/main` 就是这个提交；预览首页、`/.well-known/zu-svc` 都 200。
2. 【开发者】在干净的检出里跑 `scripts/rehearse-release.sh`。
   查：最后一行是 `rehearsal passed; nothing left behind`。
3. 【运营者】答 README「要问运营者的」七条，答案交给负责人；照 `values.example.env` 填 `~/.config/pol/zuchiangmai.com.env`。`FIRST_COORDINATOR_DID` 先留空（协调者上线后才有 did:zu）；`V02_IMPORT_KEEP`、`V02_CITY`、`V02_ROSTER` 也先留空（导入在切换之后，见「导入 V0.2 的数据」），三个都空时 `upgrade` 这一行是关着的。在自己的机器上准备一份 sibian-os 的检出，切到 V0.2 线上跑的那个提交（`git -C <检出> checkout <提交>`），导出名册要用。
   查：`node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env` 打出渲染好的层，没有报错。
4. 【运营者】确认机器：SSH 进得去、`sudo -n true` 不问密码、服务用户存在、`/srv` 所在的盘空间大于 V0.2 落盘目录的两倍、80 端口没被占（装 nginx 时它的默认站点先起在 80）。
   查：`ssh <PROD_SSH_HOST> 'sudo -n true && df -h /srv && sudo du -sh <V02_DATA_DIR>'`。
5. 【运营者】在自己的机器上跑 `deploy/zuchiangmai.com/deploy.sh --dry-run --first --create-city`，把打出来的每条远端命令交给负责人看一遍。
   查：走完门禁和 `npm run verify`，最后一行是 `dry run: nothing was sent to the machine`。
6. 【负责人】定时间（建议人少的时段），提前一天发下面的通知。

## 去还是不去（上线前一小时）

全部是「是」才上线，有一条「否」就改天：

- 预览上同一个提交没有未解决的问题；演练通过。
- dry run 的输出负责人看过、点了头。
- 正式目录 `<DID_DIRECTORY>` 能访问：`curl -fsS <DID_DIRECTORY>/` 有回应。
- 运营者手里有：SSH、`sudo`、前端代理或 DNS 的控制台，回滚要用的就是这些。
- V0.2 的发布控制器停了（它的定时器和事件桥），不然它会把 V0.2 再发上来。
- 通知发了。

## 当天

1. 【运营者】停 V0.2 的发布控制器（`sibian-release.timer` 和唤醒它的路径单元，照 sibian-os 的 `docs/agents/release.md`）。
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
   - 「smoke check on the live port」每行 `ok`；最后 `page 200`、`zu-svc 200`、`… is live at https://zuchiangmai.com`。
   停在「make the city」以后、切换以前（侧端口冒烟失败之类）：V0.2 还在答话，城已经建好（`/srv/pol-data/city.json`）。修好、提交、推送后重跑时**去掉 `--create-city`**，只用 `deploy.sh --first`：脚本不会第二次建城，带着它会被拒。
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
8a. 【第一位协调者】设默认安装。城的默认应用不是配置，是协调者在工坊里签的 `app/default` 记录（`packages/device/src/market.ts`），每台设备开机约两秒后照着装上，没有身份的访客也一样。不设的话，没有身份的人打开 `/events/<一场>` 等一会儿后看到「未安装此应用」，`/@名字` 也画不出来。在页面上打开「工坊」，对 **活动**、**园地**、**布告栏** 三个应用各做一次：点进应用页 → 右上角「⋯」→「设为默认安装」。护照是外壳自己的，不用设。
   查：工坊「已装」里出现「本城默认」一组，三个都在；用无痕窗口打开一场活动的地址 `https://zuchiangmai.com/events/<一场>`，几秒内看到这一场；打开 `https://zuchiangmai.com/@<协调者的名字>` 看到园地的个人页。
9. 【运营者】看一小时：`ssh <PROD_SSH_HOST> 'journalctl -u pol -f'` 和 nginx 的 `error.log`。
   查：没有反复重启（`systemctl show pol -p NRestarts` 是 0），没有成片的 5xx。
10. 【负责人】发「已完成」通知（下面那段的最后一句换成「已经升级完成」）。

## 导入 V0.2 的数据

把 V0.2 城里的记录封存到 V0.3、签名册、让居民升级后拿回身份和角色（`packages/upgrade/README.md`）。只往 `/srv/pol-data` 里加城签的记录：`v02/record`（原样封存）、`v02/roster`、`pol/city`（城还没有名字时），和居民来升级时的准入、角色（`city/role`）。V0.2 的落盘目录和它的备份只读，从不写。

1. 【运营者】备份已经有了：当天第 3 步 `deploy.sh --first` 打出的 `/srv/pol-backups/v02-<时间>`，第 4 步核对过、拷到了机器外的 `<本地副本>`。
   查：第 4 步打出过 `matches its manifest` 和 `is unchanged since the backup`。
2. 【运营者】在自己的机器上，用 V0.2 自己的代码导出名册（只读本地副本）：

   ```sh
   node packages/upgrade/scripts/export-roster.mjs --v02 <sibian-os 检出> --keep <本地副本>/data --out roster.json
   ```

   `<本地副本>` 是当天第 4 步拷出来的备份，V0.2 的数据在它的 `data/` 下；指着备份目录本身，它说 `the data holds 0 cities`。
   落盘目录里不止一座城时，它列出各城，加 `--city <城号>` 再跑。
   查：最后一行 JSON 的 `name` 是城的名字；`members` 和 V0.2 城里的居民数一样；`roles` 里协调者、策展人的人数对；`notTaken`（V0.2 自己也不收的）只有几条；`items` 有素材的件数。把 `city` 记下，就是 `V02_CITY`。
3. 【运营者】把导入用的副本和名册放到机器上，给服务用户读（只拷记录、文件和 did:webvh 的见证，不拷 V0.2 的钥匙）：

   ```sh
   ssh <PROD_SSH_HOST> 'sudo mkdir -p /srv/pol-upgrade/v02 && sudo rsync -a --include="*.jsonl" --include="files/***" --include="did/" --include="did/*.witness.json" --include="did/*.log.jsonl" --exclude="*" /srv/pol-backups/v02-<时间>/data/ /srv/pol-upgrade/v02/'
   scp roster.json <PROD_SSH_HOST>:/tmp/roster.json
   ssh <PROD_SSH_HOST> 'sudo mv /tmp/roster.json /srv/pol-upgrade/roster.json && sudo chown -R <SERVICE_USER>: /srv/pol-upgrade && sudo chmod -R go-rwx /srv/pol-upgrade'
   ```

   值文件里写上 `V02_IMPORT_KEEP=/srv/pol-upgrade/v02`、`V02_CITY=<城号>`、`V02_ROSTER=/srv/pol-upgrade/roster.json`。
   源是备份里的 `data/`：备份目录本身只有 `data/`、`MANIFEST.sha256`、`ABOUT`，从它拷，`--exclude="*"` 会把 `data/` 整个排除，什么也拷不过来。
   查：`ssh <PROD_SSH_HOST> 'sudo ls /srv/pol-upgrade/v02 /srv/pol-upgrade/v02/did'` 里有 V0.2 的 `*.jsonl` 和 `did/*.witness.json`，没有 `witness.key`、`city.key`；`node scripts/render-layer.ts deploy/zuchiangmai.com/layer.json ~/.config/pol/zuchiangmai.com.env | grep -A6 '"upgrade"'` 打出这三个值。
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

   查：负责人点头，说「去」。
6. 【运营者】真的导入：值文件就是第 3 步填好的那份，

   ```sh
   deploy/zuchiangmai.com/deploy.sh --layer-only
   ```

   查：`curl -s https://zuchiangmai.com/.well-known/pol-upgrade/report` 的 `records`、`archived.signed`、`withheld`、`leftOut` 和演练的那份一样（第一次跑，`archived.same` 是 0）。日志里 `[upgrade] V0.2: …`。以后主机每次启动都会再读一遍，签的是 0（`archived.same` 等于上一次的 `signed`）。
7. 【负责人】告诉居民（下面「通知居民的话」的升级那一段）：用原来那台设备（V0.2 里用的浏览器）打开 zuchiangmai.com，按「升级」；升级完在「护照」里申请入城，城照名册自动准入，原来的协调者、策展人、邀请人角色几秒内回来。他在 V0.2 写的告示、活动、报名、素材、名片由他自己的设备重签；指着别人的（报名别人的活动、评别人的素材）等那个人也升级了再补上，每次打开页面都会补。
   查：一位居民升级后，`curl -s https://zuchiangmai.com/.well-known/pol-upgrade/link/<他的 V0.2 身份号>` 是 `{"state":"linked",…}`；是 `refused` 的，`code` 说明为什么（`packages/upgrade/README.md`「升级的回答」，比如 `key-not-current`：他用的是换钥匙以前的旧设备，要换现在那台）。

导入的回滚：导入只往 `/srv/pol-data` 加城签的记录，V0.2 的数据从没被写过，回 V0.2（`rollback.sh --to-v02`）照旧。只想停下导入：把值文件里三个 `V02_` 清空，`deploy.sh --layer-only`，`upgrade` 这一行就关了，不再准入新来的人；已经签了的记录不删（记录只追加），留着无害。导入的副本 `/srv/pol-upgrade` 等 V0.3 稳定后再删（**待负责人定**），里面没有钥匙。

## 以后每次上线

【运营者】`deploy/zuchiangmai.com/deploy.sh`（不带 `--first`、`--create-city`）。先 `--dry-run`。查的和当天第 3 步一样。配置变了、代码没变：改值文件，`deploy.sh --layer-only`。

`/srv/pol-data` 的定期备份不在这几个脚本里：【运营者】按机器平台的快照或每日 `rsync` 到机器外做，至少保留七天；它里面有城的钥匙 `city.json`，丢了城就再也签不了名，按密钥保管。

## 回滚

触发（任何一条，就回滚，不现场修）：

- `deploy.sh` 在切换后的冒烟或公网检查失败；
- 切换后十五分钟内：首页或 `/.well-known/zu-svc` 不是 200，`pol` 反复重启，或成片的 5xx；
- 装过 V0.2 的设备升级后身份不见了，或 V0.2 的数据读不出来（这时**不要**让更多人打开：先回滚，再查）；
- 负责人判断要回。

怎么回：

| 情况 | 【运营者】跑 | 结果 |
|---|---|---|
| 新的一份 V0.3 有问题，上一份 V0.3 是好的 | `deploy/zuchiangmai.com/rollback.sh` | `/srv/pol` 换回上一份，主机重启，冒烟。数据不动 |
| 第一次上线就有问题，要回 V0.2 | `deploy/zuchiangmai.com/rollback.sh --to-v02` | pol 和它的 nginx 站点停下，V0.2 的单元重新启用、启动，在它自己的落盘目录上照切换时的样子跑 |

都先跑一遍 `--dry-run` 看命令。回 V0.2 之后：重新启用 V0.2 的发布控制器（第 1 步的反面）；V0.3 在 `/srv/pol-data` 里收下的东西还在，不丢，V0.2 看不到；设备上 V0.2 的 IndexedDB 一直没被删，浏览器会装回 V0.2 的 service worker。

V0.2 的落盘目录本身坏了（切换时只读过它，正常不会）：停 V0.2，`backup.sh --restore-to /srv/pol-backups/v02-<时间> <空目录>`，把空目录换到 `<V02_DATA_DIR>` 的位置，再启动。

回滚以后：【负责人】发通知说明暂时回到旧版；【开发者】在预览上复现、修好，重新走「前几天」。

## 通知居民的话

> 城邦将在 <日期> <时间>（<时区>）升级到新版，期间大约 <分钟数> 分钟打不开。升级后，请用你原来在城邦里用的那台设备（同一个浏览器）打开 zuchiangmai.com，按「升级」把身份升级过来，然后在「护照」里申请入城：城会认出你，原来的角色也会回来。你在旧版写的告示、活动、素材由你自己的设备重新签上；你的身份和记录在你自己的设备上，升级不会删除它们。如果你换过钥匙，请用换了以后的那台设备。旧版的邀请链接、活动链接会失效，需要的请重新索取。有问题请找 <联系人或渠道>。
