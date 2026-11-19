/* 管理页四个标签共用的样子：一张卡（Panel，可带标题）、卡里的一行（Row：图标、标题、一行说明，右边一个按钮；整行是链接或按钮时右边一个箭头）、
   写成按钮样子的链接（LinkButton，用 src/ui 按钮的样式），和顶上这一场的状态（StatusBadge）。字长了都折行，不省略 */
import { ChevronRight } from "lucide-react";
import { type AnchorHTMLAttributes, type ReactNode, useId } from "react";
import { domain } from "../../../v02/lib/i18n.js";
import "../../../v02/ui/button.css";
import "../../../v02/ui/tokens.css";
import { REVIEW, reviewOf, tone } from "../parts.tsx";
import type { Ev } from "../types.ts";

const t = domain("events");

export function Panel({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={"ev-panel" + (className ? " " + className : "")} aria-labelledby={title ? id : undefined}>
      {title ? (
        <h3 className="ev-panel-h" id={id}>
          {title}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

type RowProps = {
  icon: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /* 右边的按钮；不给 href、onClick 时用 */
  action?: ReactNode;
  href?: string;
  onClick?: () => void;
  tone?: "danger" | "ok";
};

/* 一行：整行是链接（href）或按钮（onClick）时，念的名字是标题，说明另念 */
export function Row({ icon, title, sub, action, href, onClick, tone }: RowProps) {
  const id = useId();
  const body = (
    <>
      <span className="ev-row-i" data-tone={tone}>
        {icon}
      </span>
      <span className="ev-row-b">
        <b id={id + "t"}>{title}</b>
        {sub ? <span id={id + "s"}>{sub}</span> : null}
      </span>
    </>
  );
  const named = { "aria-labelledby": id + "t", "aria-describedby": sub ? id + "s" : undefined };
  if (href)
    return (
      <a className="ev-mrow go" href={href} {...named}>
        {body}
        <ChevronRight className="ev-row-go" aria-hidden />
      </a>
    );
  if (onClick)
    return (
      <button type="button" className="ev-mrow go" onClick={onClick} {...named}>
        {body}
        <ChevronRight className="ev-row-go" aria-hidden />
      </button>
    );
  return (
    <div className="ev-mrow">
      {body}
      {action ? <span className="ev-row-a">{action}</span> : null}
    </div>
  );
}

export function LinkButton({
  variant = "secondary",
  className,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { variant?: "primary" | "secondary" | "ghost" }) {
  return <a data-variant={variant} className={"ui-button ev-lbtn" + (className ? " " + className : "")} {...rest} />;
}

/* 这一场到哪了：已取消、已结束，没取消、没结束的属于城、不在日历上的是待审核、已驳回、已撤回（parts.tsx 的 REVIEW），别的是已发布 */
export function statusOf(e: Ev, m: string): [string, string] {
  if (m === "cancelled") return ["cancelled", t("已取消")];
  if (m === "after") return ["ended", t("已结束")];
  const r = reviewOf(e);
  if (r !== "ok" && REVIEW()[r]) return [r, REVIEW()[r]];
  return ["on", t("已发布", { $ctx: "活动的状态：进了日历、或者不用审，大家看得到" })];
}

export function StatusBadge({ e, m }: { e: Ev; m: string }) {
  const [k, name] = statusOf(e, m);
  return (
    <span className={"ev-status " + tone(k)} data-s={k}>
      {name}
    </span>
  );
}
