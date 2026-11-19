/* 服务台各页共用的几个小零件。 */
import type { ReactNode } from "react";
import { home } from "../../v02/lib/frame.js";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { Button } from "../../v02/ui/button.tsx";
import type { Screen } from "./ctx.ts";

const t = domain("health-desk");

/** 页头。top 是顶层的页（带回桌面的键）；不是顶层的页右边是「返回」 */
export function Header({ title, top, back, children }: { title: string; top?: boolean; back?: () => void; children?: ReactNode }) {
  return (
    <header className="dk-bar">
      {top ? <Raw html={home()} /> : null}
      <h1>{title}</h1>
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

/** 一行：左边名字和说明，右边一个动作 */
export function Row({ name, meta, tone, children }: { name: ReactNode; meta?: ReactNode; tone?: "free" | "busy" | "plain"; children?: ReactNode }) {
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

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dk-group">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** 底部的三个页签：看板、待认领、设备码。红色的数只给等着处理的待认领 */
export function Tabs({ at, pending, go }: { at: Screen["k"]; pending: number; go: (s: Screen) => void }) {
  const tab = (k: "board" | "pending" | "codes", label: string, n = 0) => (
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
export const Note = ({ children, strong }: { children: ReactNode; strong?: boolean }) => <p className={strong ? "dk-note dk-notice" : "dk-note"}>{children}</p>;
