/* 我的花园统一顶栏（写作 / 网页共用）：
   - 左：‹ 花园（返回展厅）+ 可选同步状态
   - 中：极简分段切换「写作 ｜ 网页」，当前对外公开的一侧带 6px 柔绿点
   - 右：模式工具按钮 + ⋯ 菜单 + 发布 / 分享主按钮 */

import type { ReactNode } from "react";
import type { Env } from "./face.ts";
import { Back } from "./icons.tsx";

export function StudioBar({
  env,
  mode,
  leftExtra,
  right,
}: {
  readonly env: Env;
  readonly mode: "write" | "web";
  readonly leftExtra?: ReactNode;
  readonly right: ReactNode;
}): ReactNode {
  const { g, t, go } = env;
  const gardenLive = g.shown.kind === "garden" && !g.shown.off;
  const staticLive = g.shown.kind === "static" && !g.shown.off;

  const navTo =
    (path: string) =>
    (e: React.MouseEvent<HTMLAnchorElement>): void => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      go(path);
    };

  return (
    <header className="dr-bar">
      <div className="dr-bar-left">
        <a className="dr-back-link" href="/garden" onClick={navTo("/garden")}>
          <Back />
          <span className="dr-back-text">{t("花园", { $ctx: "应用名：花园，一个人的网站" })}</span>
        </a>
        {leftExtra}
      </div>

      <div className="dr-bar-center">
        <nav className="dr-mode-switch" aria-label={t("花园模式")}>
          <a
            className={`dr-mode-tab${mode === "write" ? " active" : ""}`}
            href="/garden/edit"
            aria-current={mode === "write" ? "page" : undefined}
            onClick={navTo("/garden/edit")}
          >
            <span>{t("写作")}</span>
            {gardenLive ? <span className="dr-live-dot" title={t("当前公开版本")} aria-hidden="true" /> : null}
          </a>
          <a
            className={`dr-mode-tab${mode === "web" ? " active" : ""}`}
            href="/garden/upload"
            aria-current={mode === "web" ? "page" : undefined}
            onClick={navTo("/garden/upload")}
          >
            <span>{t("网页")}</span>
            {staticLive ? <span className="dr-live-dot" title={t("当前公开版本")} aria-hidden="true" /> : null}
          </a>
        </nav>
      </div>

      <div className="dr-bar-right">{right}</div>
    </header>
  );
}
