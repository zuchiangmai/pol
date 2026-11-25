# @pol/landing

这个包自己管版本（semver），和别的包无关。

## 0.1.5 — 2026-11-25

- 打开健康时的底色换成新图标的红 #EE6656。

## 0.1.4 — 2026-11-25

- 降落页画布 DPR 上限收紧至 `1.5`，缩短同日复访 `minShow` 与收尾时长，并在底层页面就绪（`data-pol-ready`）瞬间开启 `pointer-events: none` 使首次点击直达桌面控件。

## 0.1.3 — 2026-11-25

- `palette.ts` 应用底色表补充 `/podcast` 直达路由。

## 0.1.2 — 2026-11-25

- `palette.ts` 应用底色表补充 `/spaces` 与 `/post` 直达路由。

## 0.1.1 — 2026-11-25

- 所有非首页的直接应用路由与 `/app/<ID>/…` 深度链接统一走零驻留延迟的主题底色静默遮罩（跳过竹蜻蜓降落动画），并在 `/health` 独立 manifest 激活时保留其主屏幕标题。

## 0.1.0 — 2026-11-24

- 新包：将落地页降落动画作为 pol 自己的无框架启动层从 `apps/web/src/landing.ts` 拆出并按标准重写（zumind 0170）。
- 保留完整视觉与交互体验：竹蜻蜓降落、进度点亮十二神坛与城市窗灯、落地涟漪与淡出、按本地时间与深色模式切天色、应用底色与 `/@名字` 纸色首帧、慢网提示、失败让开、1 秒无帧时钟兜底、`prefers-reduced-motion` 静止模式以及无 2D 画布环境延迟退出。
- 清除 V0.2 残留：移除开户页死代码、V0.2 门口与 `/visit/` 认城逻辑、`globalThis.sibianFly` 与 `__sibianLanding`；应用底色表改为 pol 自身应用与壳页面路由；存储键与事件名迁至 `pol.*` / `pol:*`，启动时对旧 `sibian-os:*` 键做一次回退读取以保留已有语言和访问记录。
- 译文的小份缓存读 `pol.l10n-os`（与 `@pol/locale` 存的键一致）；性能标记改为 `pol:landing`、`pol:landed`。
- 新增 `README.md`（入口、读写的键与事件、为什么手写 DOM 放在 `packages/landing` 而不是 `packages/client`）与 `test/landing.test.ts`（旧键回退、译文与目录一致、天色、底色、来访计数）。
