# AGENTS.md

pol V0.3.0：城邦软件从空白重写，前端、后端都重写，做完以后整个替代 sibian-os（V0.2）。它由两样组成：Zu 协议，和在这里定下的软件设计。

## 规矩

- **先讨论，后动手**：一件设计先在对话里和负责人讨论，他点头了才写成代码或文档。
- **实现的默认直接写**：只影响 pol、规范没定的默认（上限、选哪种曲线、示范用的类型这类），直接写进代码和说明，讲成 pol 的做法，不叫规范，也不逐条拿去问（zumind 0110）。
- **依据是最佳实践**：提方案时照做得好的项目的做法，读原文、钉出处。
- **V0.2 只是需求的来源**：看人们拿它做什么、缺什么。它的实现代码（`~/hisrad/repos/sibian-os` 的 `src/`、`server/`）不打开、不当依据。
- **一次上线**：全部开发完成后推送一次，直接覆盖线上的 V0.2。

## 去哪里找

| 要找的 | 打开 |
|---|---|
| 协议的规定：记录、地址、同步、身份、登录 | `~/hisrad/repos/zu` 的 `specs/` |
| 一件事定过没有、负责人的原话（Zu 和 pol 的决定都在这里，pol 的「影响」写 `pol`） | `~/zumind/决策/README.md` |
| 别家做法的调研笔记（讲 V0.2 现状的段落跳过） | `~/hisrad/repos/sibian-os/research_notes/` |
| Cordis：插件怎么装卸，主机和设备两棵树 | `vendor/cordis/README.md`；用法看 `packages/host/src/tree.ts`、`packages/device/src/host-link.ts` |
