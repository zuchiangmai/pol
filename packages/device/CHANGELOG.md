# @pol/device

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.2.0 — 2026-11-18

- market：app/withdrawal（撤下，ok: false 放回）、withdrawnOf、withdrawalBody；Market 多了 withdrawn。
- market：listing 可带 notes（更新说明），旧记录不变；SHORT_NAME 导出。
- market：manifestOf 在隔间里求值代码包，读出 inject 里的 svc.* 和导出的 grants；recordAccess、publishedBy、codeCid。
- 渲染器：<input type="file"> 的 accept 与 onFile，应用只拿到文件名、大小和文本。
- 确认框：store.write 和 keys.sign 可带 prompt（标题、条目、确认按钮的字），确认框照它画，底下写明插件和记录种类。

## 0.1.0 — 2026-11-18

- 第一个独立版本。设备内核：store、projections、apps（应用名册）、slots、渲染器（icon、qr、sigil、vars、pager）、确认框。
