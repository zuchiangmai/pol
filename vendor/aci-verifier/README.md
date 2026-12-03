# vendor/aci-verifier

健康网页接隐私 AI（Phala）用的 ACI 验证库：远程证明、回执、会话和 E2EE v2.1。npm 上的 `@phala/aci-verifier` 0.11.1 还没有 E2EE v2.1 客户端（`createE2eeFetch`），浏览器做不了 TLS 通道绑定（id-6），只能用 E2EE 绑定，所以先钉上游 main 的一个提交，收进仓库。

## 来源

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/Dstack-TEE/private-ai-gateway |
| 分支 | `main`（未发布，`package.json` 仍写 0.11.1） |
| 提交 | `1060d8e331cb0cdb48ac86623f36d8bf1216d5e9`（2026-12-02） |
| 目录 | `clients/verifier-ts/src/*.ts` → 这里的 `src/` |
| 许可证 | Apache-2.0，见 `LICENSE`（仓库根目录的许可证原文） |

## 本地改动

- **V1**：只收浏览器用得到的文件。上游 `src/node/`、`src/bun/`、`src/runtime/`（Node/Bun 的 TLS 钉扎和 `connectAci`，依赖 `undici`）不收；`src/*.ts` 原样拷贝，一个字没改。

## 用法

源码是纯 TypeScript（可擦除语法），pol 根目录的严格设置直接能查，不另编译；别的包经 `import … from "aci-verifier"` 用 `src/index.ts`。运行时依赖 `@phala/dcap-qvl`（Apache-2.0）验证 TDX quote，它要全局 `Buffer`，使用方在 Worker 里先装上（见 `market/health/src/client/ai.worker.ts`）。

## 升级

npm 发布带 `createE2eeFetch` 的版本后，改回 npm 依赖并删掉这个目录。在那之前换上游提交：把 `clients/verifier-ts/src/*.ts` 拷进 `src/`，跑 `npm run verify`，改上面的「来源」表。上游承诺 E2EE v2 / v2.1 至少支持到 2027-02-10，之后换 v3。
