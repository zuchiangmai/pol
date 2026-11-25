# 预览流水线首发

合进 `main` 后，CI 通过的提交会自动上到 https://polis.exe.xyz 。检查失败会回滚并记红。生产仍独立，由负责人明确授权才发布。

## 开启前

1. 第一层合进 `main` 后，运营者按 [README.md](README.md) 从笔记本上线一次。从公网读 `version.json` 并做只读冒烟。核对两次连续的 `main` push 都跑完 `Verify` 并上传各自的产物。
2. 运营者从已审查的发布安装备份程序与 timer，再按 README 登记 runner。确认备份结果成功、runner 重启后在线，记录 fork workflow 设置与 runner 可访问范围。
3. 负责人确认预览机的 runner 信任边界和以下验收，再合入启用 workflow 的第二层。

## 六步验收

把每步的运行链接和观察结果记在 PR。

1. 合入小改动，确认 workflow 自动运行，摘要和公网 `/version.json` 都显示该 SHA。
2. 第一步之前留下测试身份和记录。更新后核对身份、记录与城 DID 都在。
3. 让 W 部署时 X 和 Y 已通过 CI，刻意使较新的 Y 比 X 先完成。W 应跑完，最终应部署 Y。再确认 runner 短时离线会排队，恢复后能接上。
4. 合入一笔能通过 CI、故意将 `version.json` 写错的改动。确认原版重新上线、运行标红，触发人的 GitHub 通知到达。验收后 revert 这笔改动。
5. 从 Actions 选一份保留的旧 SHA，确认无需构建就能回退。另选一份已淘汰且早于版本戳的 SHA，确认在托管 runner 构建、安装、回读后成功。完成后回到当前 `main`。
6. 在主机运行中执行一次预览备份。按 README 恢复到空目录，用与在线站隔离的配置在侧端口启动主机，核对城 DID 和第二步的记录。确认 `/srv/pol-data` 仍在线。

## 验收不过

负责人在 Actions 页停用 **Deploy preview**，保持 CI 和机器备份运行。从笔记本用同一个 build/install 路径部署或手工切回，修复后重做失败项再启用。
