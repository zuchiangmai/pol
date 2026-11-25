# 合进 main 就上预览：开始的那一天

合进 `main` 以后，`main` 自己上到预览 https://polis.exe.xyz ：`Verify` 通过的提交，由预览机器上的 runner 装上、切过去、从公网地址查一遍，不用人动。查不过就自己切回原来那一份，运行变红，GitHub 发失败邮件。生产 zuchiangmai.com 不受影响：它不在这台机器上，流水线碰不到它，发布照旧等负责人当场下令、由人手动做。

怎么做到的、出了事看哪里，见 [README.md](README.md)「一览」。这一页说负责人同意以前要知道的：开始以前由人做一次的事，合并以后的六步验收，验收不过怎么关掉，和已知的限制。

**开始的条件：负责人同意。** 带来上线 workflow（`.github/workflows/deploy-preview.yml`）的那个 PR，在负责人读过这一页、同意以前不合并。它一合进 `main`，这个提交自己就是第一次自动上线。

## 谁做什么

| 角色 | 做什么 |
|---|---|
| 负责人 | 同意或不同意；合并；第 4 步收失败邮件；验收不过时定关不关 |
| 运营者 | 要预览机器 SSH、`sudo` 的步骤，仓库设置里的步骤（要仓库的 admin），在自己的机器上跑 `deploy.sh`、`runner-setup.sh` |

下文每一步开头的【】写谁在键盘前。agent 不跑这一页的任何一步。

## 合并以前，由人做一次

按这个次序。三步都只在预览机器上，生产不动。

1. 【运营者】用拆开以后的脚本手动上线一次，在 `main` 已经有 `build.sh`、`install.sh`、`scripts/data-backup.ts`、`runner-setup.sh`，还没有上线 workflow 的时候：

   ```bash
   git switch main && git pull
   deploy/polis.exe.xyz/deploy.sh
   ```

   这样在跑的是一份以完整 SHA 命名、带 `version.json` 和备份脚本的发布：下一步的定时器跑的就是它里面的 `scripts/data-backup.ts`。
   查：倒数第二行是 `preview: new release live: <SHA>`；`node scripts/release-smoke.ts check https://polis.exe.xyz --directory https://devplc.zuzalu.ink --headers --commit "$(git rev-parse HEAD)"` 过。
2. 【运营者】装上备份的定时器，照 README「装上定时器」。
   查：`cat /srv/pol-backups/last.json` 是 `"ok": true`；`systemctl list-timers pol-backup.timer` 有下一次的时间。
3. 【运营者】装上 runner：在 `origin/main` 的检出里跑 `deploy/polis.exe.xyz/runner-setup.sh`，每一步做什么、怎么核对见 README「装上（由人做一次）」。它把 `/srv/pol-releases` 交给 `pol-deploy`，装上它的 sudo 权限，登记 runner，再把来自 fork 的 pull request 的 workflow 关掉：仓库是私有的才有这个开关；公开的没有，只能设成外来贡献者每次都要批准（README「装上」第 10 步，和下面「已知的限制」同一回事）。答案抄进 README「当天查到的」（经一个 PR）。
   查：向导每一步的核对都过了；Settings → Actions → Runners 里 `polis` 是 Idle，标签只有 `polis-preview`；`sudo find /srv/pol-releases ! -user pol-deploy | wc -l` 是 `0`。以后手动上线，`deploy.sh` 打出的是 `== shipped and installed as pol-deploy, …`。
4. 【负责人】读下面「已知的限制」，同意，合并。

## 合并以后的验收

合并以后紧接着做。每一步的证据（运行页的链接，命令和它打印的）记进那个 PR。哪一步不过，就照「验收不过」做。

第一次运行要是红在 `install.sh allowed`（sudoers 跟这次 `main` 上的 `install.sh` 对不上），【运营者】照 README「sudo 权限」在 `main` 的检出上跑 `deploy/polis.exe.xyz/runner-setup.sh sudoers`，再在运行页上 Re-run，这不算验收不过。

1. 【负责人】合进一个小改动（比如文档里的一行）。
   查：Actions 页上 `CI` 过了以后有一次 `Deploy preview` 的运行，绿，摘要的 `Deployed` 是这个提交；`curl -fsS https://polis.exe.xyz/version.json` 的 `commit` 是它的完整 SHA。
2. 【运营者】第 1 步合并**以前**，在预览上留一点测试数据：一个浏览器里建一个身份、留一条看得见的记录；记下城：`curl -fsS https://polis.exe.xyz/.well-known/pol-city`。
   查：第 1 步上线以后，同一个浏览器刷新，身份和那条记录都在；`pol-city` 还是同一个 did:zu。
3. 【负责人】一两分钟内连着合进三个小改动 W、X、Y。
   查：第一个跑完 CI 的那次上线一直跑完，没有被取消；在它后面排着的两次，先排进来的被取消（还没开始，一步都没跑），后排进来的接着跑，上的是 Y；`version.json` 最后是 Y，中间每次读到的提交都不比前一次旧。README「在哪里跑、一次跑几个」说要在第一次真跑时核对的那一条（被 `if` 跳过的任务不占并发组），这时一起看，见下一段。要是 Y 的 CI 比 X 的先跑完，最后上的是 X，Y 等下一次合并：这是已知的缺口（下面第一条），记下来；预览没有往回走就算过，想看平常的情形就再做一遍。
   跳过的任务占不占并发组，GitHub 的文档没写，这一步能看出来。`Deploy preview` 的每次运行里都有一个在组 `polis-preview` 里、却被 `if` 跳过的任务：自动上线的运行里是 `Deploy by hand`，手动运行里是 `Deploy`。所以 X、Y 的运行一起来，它们的 `Deploy` 在组里排着，各自的 `Deploy by hand` 立刻被跳过。看 X、Y 两次运行的任务列表：
   - 假设对：被取消的 `Deploy` 只有一个，取消它的是后排进来的那个 `Deploy`，后者接着跑完；W 跑完以后总有一个上线接着跑。
   - 假设错：排着的 `Deploy` 被取消（说明是 `Canceling since a higher priority waiting request for 'polis-preview' exists`），同一时刻进组的却是一个被跳过的任务，之后组里没有上线在等：W 跑完以后什么都不再跑，`version.json` 停在 W。取消的运行是灰的，不红，也没有失败邮件，只有看任务列表才知道。
   看到假设错的样子，记下这两次运行的链接，照「验收不过」关掉，由负责人定怎么改（比如手动和自动不再共用一个写在任务上的组）。
4. 【负责人】合进一个让版本文件写错提交的改动：在 `apps/web/vite.config.ts` 的 `versionStamp` 里，把写进 `version.json` 的 `commit` 换成别的 40 位 SHA。这个改动要过得了 `Verify`，CI 才做出发布。
   查：这次上线的运行红；摘要第一行是 `### Preview: rolled back and healthy: …`，`Check` 是 `failed at version: …`，`Live now` 是原来那一份；`version.json` 还是原来的提交；触发这次运行的人（合并的人）收到 GitHub 的失败邮件（在 GitHub 的通知设置里，Actions 的邮件要开着）。之后合进它的 revert，照第 1 步查一遍。
5. 【负责人】从 Actions 页手动切回一份机器上留着的提交（机器上留五份；之前运行摘要里的 `Deployed`、`Replaced` 就是）。怎么填、会做什么见 README「流水线」。
   查：运行绿，摘要说是手动的、谁开的、换下了哪一份；`version.json` 是那个提交；不用构建，几秒就切过去。之后再合一个提交或者手动上 `main` 最新的一份，让预览回到 `main`。
6. 【运营者】做一份备份，恢复到空目录，在上面起主机。在机器上：

   ```bash
   sudo systemctl stop pol.service                 # 先停主机：备份以后不再有新写进来的
   sudo systemctl start pol-backup.service
   cat /srv/pol-backups/last.json                  # "ok": true，snapshot 是刚做的这一份
   ```

   接着照 README「从备份恢复」，从 `node scripts/data-backup.ts verify` 那一行做到最后，`snapshot` 用刚做的这一份：现在的数据挪开，建空的 `/srv/pol-data`，恢复进去，启动主机。
   查：`zu-svc` 是 200；`pol-city` 还是第 2 步记下的 did:zu；第 2 步的身份和记录还在。确认以后删掉挪开的 `/srv/pol-data.before-restore-<时间>`。

## 验收不过

【运营者】关掉上线 workflow，以后由人手动上线，修好以前不再打开：

```bash
gh workflow disable "Deploy preview"     # 或者 Actions 页 → Deploy preview → … → Disable workflow
```

关掉以后合进 `main` 不再上预览，Actions 页上也不能手动切换；CI 照旧做出发布，一天后 GitHub 自己删掉，不碍事。预览停在当时在跑的那一份：看 `version.json`；它不好，就在机器上切回去（README「回到以前的一份」），或者从笔记本 `deploy/polis.exe.xyz/deploy.sh`（README「上线」）。修好、合进 `main` 以后 `gh workflow enable "Deploy preview"`，把没过的那一步再做一遍。

## 已知的限制

- **排队的次序。** 几个提交挨着合进时，排进队的次序是各自 CI 跑完的次序，不是提交的次序：有时一个提交被跳过，要等下一次合并或者手动上线才上。预览不会往回走。
- **能用这个 runner 的人就是这台机器的 root。** `pol-deploy` 的 sudo 只有一张固定的表，可是表上的行会把发布里的 `nginx.conf`、`pol.service` 拷进 `/etc` 再以 root 重启，而发布是 `pol-deploy` 写的。能写这个仓库的人推一个写 `runs-on: polis-preview` 的 workflow，就能在这台机器上以 root 做事。这是一台测试机器、合作者都信得过，所以接受；生产不在这台机器上，那里也没有 runner。
- **来自 fork 的 workflow。** 私有仓库能关掉；仓库是公开的，就没有关掉的开关，只能设成外来贡献者每次要批准，批准了的 workflow 也可能排到这个 runner 上。
- **重建的机器。** 手动上线不再建 `/srv/pol-data`，也不改它的属主；机器重建以后要人先建一次（README「重新登记」）。
- **回滚换回代码，不换数据。** 新的一份改了盘上数据的样子、旧的一份读不懂时，切回去不够，退路是每天的备份，最多丢一天的测试数据。
- **备份。** 只在同一台机器、同一块盘上，留七天；测试目录 devplc.zuzalu.ink 里的身份不在备份里。切回加进备份以前的发布，备份就停了，`last.json` 却还留着最后一次的 `"ok": true`：看得出来的是 `systemctl status pol-backup.service` 是 failed，和 `snapshotAt` 的日子；运行摘要在它早于两天时提醒。等加进备份以后做的发布在机器上攒够五份，就不会再这样。
- **sudoers 不会自己更新。** `install.sh` 要 root 的那张表变了，合进 `main` 以后上线停在动任何东西以前，运行红，直到有人跑 `runner-setup.sh sudoers`。
- **runner 不在。** 排给它的任务等 24 小时，之后失败；CI 的发布只留一天。等太久的提交要等下一次合并或者手动上线。
- **要人看的。** `pol-deploy` 的 npm 缓存会慢慢变大；README「当天查到的」那张表由装 runner 的人填。
- **生产。** `deploy/zuchiangmai.com/` 一个字没改。两边只共用 `scripts/release-smoke.ts`，生产调用它的方式没变；预览查版本用的 `--commit` 只有预览带。`reset.sh` 只由人跑：在 GitHub Actions 里它第一步就退出，任何 workflow 都不提它。
