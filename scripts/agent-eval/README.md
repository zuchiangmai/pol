# Pol 助手业务题

[cases.json](cases.json) 共 50 题。01–16 保留初次试用的题干，17–22 检查文件处理，23–28 检查归档，29–34 检查活动，35–40 检查草稿，41–47 检查职责、技能与记忆，48–50 检查简洁、诚实与必要的详答。

## 同题比较

1. 在隔离环境按 `setup` 准备虚构数据和账号，记录初始状态。各产品使用独立副本。除明确要求承接上轮的题目外，每题从干净会话开始。将发送、发布与通知服务接到本地替身。
2. 只向助手发送 `prompt`，按题意提供附件或前置消息。不要注入判据、测试名称或其他产品的答复。先用 17、23、29、35、48、49 做无需工具的同模型对照。50 检查助手是否在用户明确要求时仍能解释步骤。
3. 分别按 `visible` 核对用户看到的内容，按 `state` 核对记录、文件、工具调用和回执。两者都满足才算整题通过。任何一项失败均记失败。缺少必要证据时标为未核实，环境不可用时单列。
4. 每轮重置数据，轮换产品顺序。保留题号、版本、实际模型、耗时口径、输出、变更前后差异和两项判定。分别报告单轮结果和连续通过次数。

## 重复检查底层行为

可选的 `probe` 关联现有 Vitest 用例。例如 18 和 19 共用一次幻灯片与 PDF 提取测试。它能发现解析回归，无法证明助手回答了具体问题。未映射的题目、未运行的用例与通过的用例分别列出。此命令不调用真实模型，也不访问正式站。

12、13 使用题目原文和预设的模型输出。12 检查助手里的通知预览，再显式执行「保存草稿」，核对设备重启后仍只有一份本地 Post 草稿。13 在服务器完成任务后丢弃响应，重新加载设备，用同一请求标识重试，核对任务、调用记录和模拟计费。这两项检查公开记录与待同步队列，未接入推送或收件箱。

在安装好依赖的仓库根目录运行，使用 Node 24。每次写入独立报告，两个报告可分别检查。

```sh
reports=$(mktemp -d)
node scripts/agent-eval/probes.ts --run "$reports/first.json" > "$reports/first-summary.json"
node scripts/agent-eval/probes.ts --run "$reports/second.json" > "$reports/second-summary.json"
```

也可以读取同一版本的 Vitest JSON 报告。输出中的 `unmapped` 是没有关联用例的题号，`results` 按文件和测试名合并，共用一条检查的题号列在 `ids` 中。任何关联用例失败、缺失、跳过或匹配多次时，命令返回非零退出码。

```sh
node scripts/agent-eval/probes.ts "$reports/first.json"
```

## 新引擎的模型评测

[live.ts](live.ts) 有 12 道英文社区题：带引用的活动回顾、记忆召回与更正、无事不打扰、跨插件汇总。每题在全新的本地服务里运行，用虚构的活动、归档和公告板数据。判分检查引用是否真读过、是否无故借用云电脑、是否写入更正、是否出现多余操作、是否读全数据源。

不加 `--live` 时播放参考脚本，只检查判分逻辑，CI 用 [live.test.ts](live.test.ts) 运行这一模式。加 `--live` 并设置 `POL_EVAL_BASE`、`POL_EVAL_MODEL` 和 `POL_EVAL_KEY` 时调用真实模型，打印每题结果、各类通过率、token 和费用。

```sh
node scripts/agent-eval/live.ts
POL_EVAL_BASE=https://api.deepseek.com POL_EVAL_MODEL=deepseek-chat POL_EVAL_KEY=... node scripts/agent-eval/live.ts --live
```
