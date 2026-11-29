import { ChevronRight } from "lucide-react";
import { type AnchorHTMLAttributes, type ReactNode, useId } from "react";
import "@pol/ui-kit/button.css";
import "@pol/ui-theme/tokens.css";
import type { Ev } from "../../model.ts";
import type { T } from "../kit.ts";
import { LISTED, REVIEW, reviewOf, tone } from "../parts.tsx";

export function Panel({
  title,
  children,
  className,
}: {
  readonly title?: string;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  const id = useId();
  return (
    <section className={`ev-panel${className ? ` ${className}` : ""}`} aria-labelledby={title ? id : undefined}>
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
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly sub?: ReactNode;
  readonly action?: ReactNode;
  readonly href?: string;
  readonly onClick?: () => void;
  readonly tone?: "danger" | "ok";
};

export function Row({ icon, title, sub, action, href, onClick, tone }: RowProps): ReactNode {
  const id = useId();
  const body = (
    <>
      <span className="ev-row-i" data-tone={tone}>
        {icon}
      </span>
      <span className="ev-row-b">
        <b id={`${id}t`}>{title}</b>
        {sub ? <span id={`${id}s`}>{sub}</span> : null}
      </span>
    </>
  );
  const named = { "aria-labelledby": `${id}t`, "aria-describedby": sub ? `${id}s` : undefined };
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
}: AnchorHTMLAttributes<HTMLAnchorElement> & { readonly variant?: "primary" | "secondary" | "ghost" }): ReactNode {
  return <a data-variant={variant} className={`ui-button ev-lbtn${className ? ` ${className}` : ""}`} {...rest} />;
}

export function statusOf(t: T, e: Ev, m: string): [string, string] {
  if (m === "cancelled") return ["cancelled", t("已取消")];
  if (m === "after") return ["ended", t("已结束")];
  const r = reviewOf(e);
  const said = REVIEW(t)[r];
  if (r !== "ok" && said) return [r, said];
  return ["on", LISTED(t)];
}

export function StatusBadge({ t, e, m }: { readonly t: T; readonly e: Ev; readonly m: string }): ReactNode {
  const [k, name] = statusOf(t, e, m);
  return (
    <span className={`ev-status ${tone(k)}`} data-s={k}>
      {name}
    </span>
  );
}
