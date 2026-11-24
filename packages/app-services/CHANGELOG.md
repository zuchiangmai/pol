# @pol/app-services

这个包自己管版本（semver），和别的包无关。0.1.0 之前的改动都算 0.0.x，不再逐条补记。

## 0.1.19 — 2026-11-25

- 社交服务展示排序前置 X 与 Instagram（`x` → `ins` → `bsky` → `farcaster`）。

## 0.1.18 — 2026-11-25

- 统一「服务」页所有白卡（概览卡、应用服务、社交平台账号、导入环境变量、来源与密钥卡）的左右 `16px` 内边距与行内间距，并修复社交平台列表项的重复垂直内边距；非本城居民在概览卡中明确提示当前仅显示公开服务、加入成为居民后可使用更多服务。

## 0.1.17 — 2026-11-25

- 支持多平台社交发布服务（`bsky`、`farcaster`、`x`、`ins`）的名称与说明展示，并在社交服务启用时渲染「社交平台账号」连接卡片与授权 `Sheet`（OAuth 跳转授权、应用密码 / Signer 绑定与二次确认断开）。

## 0.1.16 — 2026-11-24

- 服务名映射移除已废弃的 `feed`（播客订阅）。

## 0.1.15 — 2026-11-24

- 重设计「设置 › 服务」界面与交互：顶部概览卡总结服务可用状态与默认来源；各项服务补齐一句话用途说明并按异常/自定义/常用顺序排列；单来源服务显示静默状态，多来源或失效选择改用 `@pol/ui-kit` 的 `Select`；无密钥的本城来源不再重复画半宽卡片；「导入环境变量」作为独立设置行点击弹出 `Sheet`（支持粘贴与选文件）；密钥与变量行点击弹出 `Sheet` 支持修改与二次确认删除，模型 `ServicesModel` 新增 `deleteKey`。

## 0.1.14 — 2026-11-24

- 复用 `SlotMap` 中的 `hall.section` 声明，移除 `ctx.slots as unknown` 强转。

## 0.1.13 — 2026-11-24

- 服务列表补齐 `art`（纪念章绘制）与 `shot`（网页截图）的人话名称，不再显示原始英文代号。

## 0.1.12 — 2026-11-24

- 改从 `@pol/names` 引入 `NameService` 类型或从 `@pol/bundle-device/modules` 引入设备模块表；行为不变。

## 0.1.11 — 2026-11-24

- 语言、词典与权限文案改从 `@pol/locale` 引入；行为不变。

## 0.1.10 — 2026-11-22

- `package.json` 列出代码里用到、原来没写的包：`@pol/app-kit`、`@pol/ui-kit`、`react`。只是补写，装的东西不变（都由别的包带着装上）。

## 0.1.9 — 2026-11-21

- 服务一节画设计的 `.btn` 和 `.field` 里的输入框：引入 `@pol/ui-kit/kiln.css`。

## 0.1.8 — 2026-11-21

- 注释不再指着已删的 `packages/ui/src/views/hall/view.jsx`：放进 `hall.section` 的一节拿到什么，由设置（`packages/app-hall`）的 `HallSectionOwner` 声明。代码不变。

## 0.1.7 — 2026-11-21

- 清单里去掉 `slots: ["settings.pages"]`（这个位置删了）；界面插件的测试在替身框架上补一个不绑定城的会话作用域，因为渲染器自己不再装（P1b，会话作用域是 `ui-city` 的）。

## 0.1.6 — 2026-11-20

- 照 dsh 式重写成两面（P3）：对象层自己提供模型 `model.services`（`src/model.ts`、`src/table.ts`）：一个源 `services`（`rows`、`cards`、`loose`，没变的部分保持同一个引用）和三个动作 `choose`、`setKey`、`importEnv`；在本人做的改动生效后、一项服务来了或走了（`svc.<名>`）时、有组件开始听时，只读本机重读。不再经门 `ctx.views.show("services.section", api)`。
- 界面插件 `@pol/app-services/client`（`src/client/`）：只拿 props 的 `ServicesSection`，登记进设置留出的位置 `hall.section`（`id` 是 `services`，排 10），文字用 `pol-services`，动作经 `withSaid`；设置的框架在哪，它就在哪，模型没了它自己撤。每一屏的 HTML 和迁之前逐字相同（`test/screens/`）。

## 0.1.5 — 2026-11-20

- pol 原来的插槽服务改名 `views`：`inject` 和调用改成 `ctx.views`（根上的 `slots` 让给 dsh 的插槽注册表）。

## 0.1.4 — 2026-11-19

- 「服务」成了设置里的一段（`services.section`，画在 `hall.section`），不再是单独一页。api 按来源分卡片（`cards`）：来源的编号是提供它的插件（或 `city`），变量写了哪些插件能用，就进哪张卡片；没有来源能用的放在 `loose`。改值时保留原来的 secret 和 hosts。

## 0.1.3 — 2026-11-19

- 「服务」一页的字跟着这个人的语言（`@pol/ui/words`）：V0.2 有的词用 V0.2 的域，新句子在 `pol-services`；网址、插件的列举经 `fmt.list`。导入后说导入了几个，按画的时候的语言说。

## 0.1.2 — 2026-11-18

- about.home 是 /settings。

## 0.1.1 — 2026-11-18

- 有了 `about`（名字、一句说明、版本、页面地址）。

## 0.1.0 — 2026-11-18

- 第一个独立版本。「服务」设置页：服务表和密钥表，照 kiln-ui 设计稿。
