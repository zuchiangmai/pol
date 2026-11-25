/* 服务台各页共用的几个小零件。都只拿 props；字由传进来的 t 说。 */
import { Button } from "@pol/ui-kit/button";
import type { ReactNode } from "react";
import type { Screen, T } from "./face.ts";

/** 回桌面的键（根接住 data-home）。pol: drawn as the desk always drew it, the chevron inside the button. */
function Home({ t }: { readonly t: T }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <button type="button" className="home" data-home="" aria-label={t("返回桌面")}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M14 6l-6 6 6 6" />
        </svg>
      </button>
    </span>
  );
}

/** 页头。top 是顶层的页（带回桌面的键）；不是顶层的页右边是「返回」 */
export function Header({
  title,
  top,
  switcher,
  back,
  t,
  children,
}: {
  readonly title: string;
  readonly top?: boolean;
  readonly switcher?: ReactNode;
  readonly back?: () => void;
  readonly t: T;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="dk-bar">
      {top ? (switcher ?? <Home t={t} />) : null}
      {/* the city's app switcher already names the app: the title is only for screen readers then */}
      <h1 className={top && switcher ? "visually-hidden" : undefined}>{title}</h1>
      <div className="dk-bar-acts">
        {children}
        {back ? (
          <Button variant="ghost" onClick={back}>
            {t("返回")}
          </Button>
        ) : null}
      </div>
    </header>
  );
}

/** 只有标题和回桌面的键的页头（没有权限、出错、读取中） */
export function Bar({ title, switcher, t }: { readonly title: string; readonly switcher?: ReactNode; readonly t: T }): ReactNode {
  return (
    <header className="dk-bar">
      {switcher ?? <Home t={t} />}
      <h1 className={switcher ? "visually-hidden" : undefined}>{title}</h1>
    </header>
  );
}

/** 一行：左边名字和说明，右边一个动作 */
export function Row({
  name,
  meta,
  tone,
  children,
}: {
  readonly name: ReactNode;
  readonly meta?: ReactNode;
  readonly tone?: "free" | "busy" | "late" | "plain";
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <div className="dk-row">
      <div className="dk-row-main">
        <div className="dk-row-name">{name}</div>
        {meta ? <div className={`dk-row-meta dk-${tone ?? "plain"}`}>{meta}</div> : null}
      </div>
      {children ? <div className="dk-row-act">{children}</div> : null}
    </div>
  );
}

export function Group({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactNode {
  return (
    <section className="dk-group">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** 底部的三个页签：看板、待认领、设备码。红色的数只给等着处理的待认领 */
export function Tabs({
  at,
  pending,
  go,
  t,
}: {
  readonly at: Screen["k"];
  readonly pending: number;
  readonly go: (s: Screen) => void;
  readonly t: T;
}): ReactNode {
  const tab = (k: "board" | "pending" | "codes", label: string, n = 0): ReactNode => (
    <Button variant="ghost" className="dk-tab" aria-current={at === k ? "page" : undefined} onClick={() => go({ k })}>
      {label}
      {n > 0 ? <span className="dk-num">{n}</span> : null}
    </Button>
  );
  return (
    <nav className="dk-tabs">
      {tab("board", t("看板"))}
      {tab("pending", t("待认领"), pending)}
      {tab("codes", t("设备码"))}
    </nav>
  );
}

/** 一行说明（灰） */
export const Note = ({ children, strong }: { readonly children: ReactNode; readonly strong?: boolean }): ReactNode => (
  <p className={strong ? "dk-note dk-notice" : "dk-note"}>{children}</p>
);
