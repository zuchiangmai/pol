# @pol/device

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.2.3 — 2026-11-18

- 新增 `ctx.city`（`CityService`）：应用看城的唯一窗口，给出在哪座城、本人是不是居民、任什么职、谁任什么职；应用不自己折叠治理链。
- 新增 `ctx.random`（`RandomService`）：隔间里没有随机数，要做密文的应用（邀请）在这里取字节。
- 新增 `ctx.clock`（`ClockService`）：隔间里没有时钟，应用在这里问时间和时区。
- `ctx.store` 新增 `remove`：撤掉本人在一个路径上的记录（签一条没有正文的记录头），应用可调。
- 插槽新增 `drawOne`（内核用）：只画一个应用放进插槽的界面，给应用自己的页面用。
- 界面新增 `select`、`option` 两个标签，输入框新增 `date`、`time`、`datetime-local` 三种类型。

## 0.2.2 — 2026-11-18

- 每个内核服务有 `about`（名字、一句说明、版本）；版本读自 package.json。
- apps：`shipped()` 的每一行带名字、说明、版本、页面地址和用到的服务。

## 0.2.1 — 2026-11-18

- 确认框的文字按记录种类登记（zumind 0137）：`keys.describe(种类, 读法)`，只有启动组的插件能登记；确认框从正在签的记录和内容读出标题和条目。
- `keys.sign(记录, 内容)`：给了内容就核对它是记录指向的那一份。
- 不兼容：`store.write` 和 `keys.sign` 不再收 prompt。
- apps：`shipped()` 列出随 pol 发布的行（内核服务和启动组的应用），给工坊「已装」用。

## 0.2.0 — 2026-11-18

- market：app/withdrawal（撤下，ok: false 放回）、withdrawnOf、withdrawalBody；Market 多了 withdrawn。
- market：listing 可带 notes（更新说明），旧记录不变；SHORT_NAME 导出。
- market：manifestOf 在隔间里求值代码包，读出 inject 里的 svc.* 和导出的 grants；recordAccess、publishedBy、codeCid。
- 渲染器：<input type="file"> 的 accept 与 onFile，应用只拿到文件名、大小和文本。
- 确认框：store.write 和 keys.sign 可带 prompt（标题、条目、确认按钮的字），确认框照它画，底下写明插件和记录种类。

## 0.1.0 — 2026-11-18

- 第一个独立版本。设备内核：store、projections、apps（应用名册）、slots、渲染器（icon、qr、sigil、vars、pager）、确认框。
