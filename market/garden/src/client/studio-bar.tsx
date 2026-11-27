/* 我的花园统一顶栏（写作 / 网页共用）：
   - 左：‹ 花园（返回展厅）+ 可选同步状态
   - 中：极简分段切换「写作 ｜ 网页」，当前对外公开的一侧带 6px 柔绿点
   - 右：模式工具按钮 + ⋯ 菜单 + 发布 / 分享主按钮 */

import { PageBar } from "@pol/ui-kit/page-bar";
import type { MouseEvent, ReactNode } from "react";
import type { Env } from "./face.ts";

const GARDEN_PICTURE = { app: { icon: "p-garden", color: "green" } } as const;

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
  const { g, t, go, appTitle, uiActions } = env;
  const gardenLive = g.shown.kind === "garden" && !g.shown.off;
  const staticLive = g.shown.kind === "static" && !g.shown.off;

  const navTo =
    (path: string, nextMode: "write" | "web") =>
    (e: MouseEvent<HTMLAnchorElement>): void => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      uiActions.setStudioMode(nextMode);
      go(path);
    };

  const barActions = (
    <>
      {leftExtra}
      <nav className="dr-mode-switch" aria-label={t("花园模式")}>
        <a
          className={`dr-mode-tab${mode === "write" ? " active" : ""}`}
          href="/garden/edit"
          aria-current={mode === "write" ? "page" : undefined}
          onClick={navTo("/garden/edit", "write")}
        >
          <span>{t("写作")}</span>
          {gardenLive ? <span className="dr-live-dot" title={t("当前公开版本")} aria-hidden="true" /> : null}
        </a>
        <a
          className={`dr-mode-tab${mode === "web" ? " active" : ""}`}
          href="/garden/upload"
          aria-current={mode === "web" ? "page" : undefined}
          onClick={navTo("/garden/upload", "web")}
        >
          <span>{t("网页")}</span>
          {staticLive ? <span className="dr-live-dot" title={t("当前公开版本")} aria-hidden="true" /> : null}
        </a>
      </nav>
      {right}
    </>
  );

  const plain = <PageBar title={appTitle} picture={null} back={{ label: t("返回"), go: () => go("/garden") }} actions={barActions} />;
  const bar =
    (env.renderFactorySlot
      ? env.renderFactorySlot(
          "city.bar",
          { title: appTitle, picture: GARDEN_PICTURE, goBack: () => go("/garden"), actions: barActions },
          { fallback: plain },
        )
      : null) ?? plain;
  const line = env.renderFactorySlot ? env.renderFactorySlot("city.line", {}) : null;

  return (
    <>
      {bar}
      {line}
    </>
  );
}
