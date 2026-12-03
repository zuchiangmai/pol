import { PageBar } from "@pol/ui-kit/page-bar";
import type { MouseEvent, ReactNode } from "react";
import type { Env } from "./face.ts";

const GARDEN_PICTURE = { app: { icon: "p-garden", color: "green" } } as const;

export function StudioBar({
  env,
  mode,
  subTitle,
  backHref = "/garden",
  leftExtra,
  right,
}: {
  readonly env: Env;
  readonly mode: "write" | "web";
  readonly subTitle?: string;
  readonly backHref?: string;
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
      go(path, { replace: true });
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
          href="/garden/studio"
          aria-current={mode === "web" ? "page" : undefined}
          onClick={navTo("/garden/studio", "web")}
        >
          <span>{t("网页")}</span>
          {staticLive ? <span className="dr-live-dot" title={t("当前公开版本")} aria-hidden="true" /> : null}
        </a>
      </nav>
      {right}
    </>
  );

  const plain = (
    <PageBar
      title={subTitle ?? appTitle}
      picture={null}
      back={{ label: t("返回"), go: () => (env.up ? env.up(backHref) : go(backHref)) }}
      actions={barActions}
    />
  );
  const bar =
    (env.renderFactorySlot
      ? env.renderFactorySlot(
          "city.bar",
          {
            title: appTitle,
            ...(subTitle ? { subTitle } : {}),
            picture: GARDEN_PICTURE,
            goBack: backHref,
            actions: barActions,
          },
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
