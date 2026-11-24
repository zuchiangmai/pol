# @pol/app-log：日志

V0.2 的「日志」搬到 pol：这台设备存着的每一条签过名的记录。随 pol 来的插件（boot 组），直接用内核的 `ctx.store`。照 dsh 式分两面（`packages/ui/README.md`）：对象层（`src/index.ts`、`src/book.ts`）提供模型 `model.log`（类型在 `src/model.ts`：一个源 `book`，和验证、导出、导入、当面递几个动作）；界面插件（`src/client/`，页面组合包里的 `app-log-ui` 一行）把页面登记进 `main`，键是 `app-log`，外壳的 `/settings/log` 画它。点开一条是 `/settings/log/<CID>`；从「设置 → 数据 → 记录」进来。读文件、下载、剪贴板在界面插件的 `apply` 里（`src/client/browser.ts`），导出与导入、粘贴、没通过的和没收下的、在框里不能下载时给人复制的，都是部件库的 `Sheet`。

| 做什么 | 怎样做 |
|---|---|
| 列出 | `ctx.store.query({ all: true })`：被替换的、被撤掉的都在；再加上主机没收下的（`ctx.store.refused()`），旁边写主机的词。本机写的、主机还没收下的标「未送出 / 送出中」。只在有人看（订阅了源）时读，读只读本机；看着的时候一批记录到了合成一次读 |
| 重新逐条验证 | 每一条照 specs/record.md「Verifying a Record」从头验：签名、签名的钥匙是不是签名者的（和本机记录库用同一个目录）、`prev`、正文和它的 CID。读不到钥匙的（断网）单独数，不算没通过 |
| 导出 | 下面的文件。「导出全部」是本机全部；「导出本人签名的记录」只要本人签的 |
| 导入 | 只认下面的文件。每一条先验，验过才经 `ctx.store.accept` 收下；没收下的列出第几条、哪一条、为什么 |
| 当面发送、当面接收 | 要等设备之间的直连（ARCHITECTURE.md（Kernel and default plugins）第 8 步）。按钮在，按了说明还不能用 |

导入的记录先存在本机。本人签的、主机还没有的，下次和主机比对这个集合时送出去（`ctx.sync`）。

## 文件

一个 JSON 文件，人能打开看，签过名的东西原样放着：

```json
{
 "format": "pol/records",
 "v": 1,
 "by": "did:zu:…（导出的人；没有打开身份时是空的）",
 "at": "2026-11-19T08:00:00.000Z",
 "records": [
  {
   "cid": "bafyrei…",
   "header": "<记录头的 DRISL 字节，base64>",
   "body": "<正文的 DRISL 字节，base64>"
  }
 ]
}
```

- `header` 是签名时的那几个字节（specs/record.md 的头，含 `pub`、`sig`），记录的 CID 就是这几个字节的哈希。所以从文件读回来的记录，CID 和原来一样，谁拿到都能自己验。
- `body` 是正文的 DRISL 字节，CID 是头里 `body` 写的那一个。撤掉的记录（头里 `body` 是 null）没有这一项；本机没有正文的记录也没有。
- `cid` 只是给人看的；读的时候按字节重算，和写着的不一样就不收。
- 记录按 `at` 从早到晚排，一条排在它 `prev` 里的记录后面。
- 记录引用的文件（图片、声音）不在里面：记录里写着它们的 CID，本城的主机按 CID 给。

读文件时，不是这个格式（`format`、`v` 不对、没有 `records`）整份不读。一条读不出来的（不是 base64、不是记录头、头不是规范编码、正文和 CID 对不上），只这一条不收，写明原因。

写和读在 `src/archive.ts`（`writeArchive`、`readArchive`），导出就是 `writeArchive`，导入只认它写出来的东西。
