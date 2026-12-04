import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import type { ReactNode } from "react";
import type { DeskProps, Screen, T } from "./face.ts";

const DESK_PICTURE = { app: { icon: "p-asklepios", color: "teal" } } as const;

export function Header({
  title,
  subTitle,
  p,
  back,
  t,
  children,
}: {
  readonly title: string;
  readonly subTitle?: string;
  readonly p: DeskProps;
  readonly back?: () => void;
  readonly t: T;
  readonly children?: ReactNode;
}): ReactNode {
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={back ? { label: t("Back"), go: back } : { label: t("Back to Home"), go: () => p.go("/") }}
      {...(children ? { actions: children } : {})}
    />
  );
  const bar = p.renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: DESK_PICTURE,
      ...(back ? { goBack: back } : {}),
      ...(children ? { actions: children } : {}),
    },
    { fallback: plain },
  );
  const line = p.renderFactorySlot("city.line", {});
  return (
    <>
      {bar}
      {line}
    </>
  );
}

export function Bar({ title, p, t }: { readonly title: string; readonly p: DeskProps; readonly t: T }): ReactNode {
  return <Header title={title} p={p} t={t} />;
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
      {tab("board", t("Dashboard"))}
      {tab("pending", t("Unclaimed"), pending)}
      {tab("codes", t("Device code"))}
    </nav>
  );
}

/** 一行说明（灰） */
export const Note = ({ children, strong }: { readonly children: ReactNode; readonly strong?: boolean }): ReactNode => (
  <p className={strong ? "dk-note dk-notice" : "dk-note"}>{children}</p>
);
