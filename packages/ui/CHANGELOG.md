# @pol/ui

这个包自己管版本（semver），和别的包无关。

## 0.1.0 — 2026-11-19

- 新建：设备的 React 层，`ctx.ui`。照 DeepSeek Harness 的做法（zumind 0144）：用它的插槽注册表（`@deepseek-ai/dsh-client-ui-slots`）、React 渲染器（`dsh-client-ui-renderer`）和状态存储（`dsh-client-store`），版本钉在 0.1.7-rc.1，和 V0.2 线上的一样。它们要的 Cordis 给的是 pol 自己收的那一份。
- dsh 的插槽注册表也叫 `slots`，和 pol 现有的重名，所以它活在自己的上下文里（`ctx.isolate("slots")`）；pol 原来的插槽不动。
- 根登记两个子插槽：`city.app`（按应用分派）和 `city.overlay`（叠在上面的一列，现在只有提示条）。
- 第一个视图：布告栏，V0.2 的 `view.jsx` 原样搬来（改成了 TSX），连同它的样式。V0.2 的视图要的几样（`useTick`、`fmt`、返回键、底样式）在 `src/v02/`。
- pol 加的只有一处：还没送到本城的告示，在那张纸上写「未送出」或「送出中」。
