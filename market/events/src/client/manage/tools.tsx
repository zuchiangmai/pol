import { withFrom } from "@pol/contract/routes";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronDown, Pencil, Settings2, Users } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ev } from "../../model.ts";
import { capabilityOn } from "../jit.ts";
import type { Kit } from "../kit.ts";
import { manageHome, Row, useManageOwner } from "./ui.tsx";

const FOCUSABLE = "a[href], button:not([disabled])";

/** 更多工具: the day's less used tools, a menu on a wide page and a bottom sheet on a narrow one. */
export function MoreTools({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const { t } = k;
  const owner = useManageOwner(k, e, "live");
  const record = useMemo(() => ({ sub: e.id }), [e.id]);
  const [open, setOpen] = useState<"" | "menu" | "sheet">("");
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  const wide = k.a.wide();
  const home = manageHome(e);
  const tools: [ReactNode, string, string][] = [
    [<Users key="i" aria-hidden />, t("名单", { $ctx: "管理页的标签：报名的人" }), `${home}/guests`],
    [<Settings2 key="i" aria-hidden />, t("本场能力设置"), `${home}/settings`],
    [<Pencil key="i" aria-hidden />, t("编辑活动内容"), withFrom(`/events/${e.id}/edit`, home)],
  ];
  const toolbox = open ? k.renderSlot("events.toolbox", owner) : null;
  const recorder = open && capabilityOn(e, "zutalk") ? k.renderSlot("events.record", record) : null;
  const items = (): HTMLElement[] => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useLayoutEffect(() => {
    if (open !== "menu" || !menu.current) return;
    for (const x of menu.current.querySelectorAll<HTMLElement>(`.ev-more-slot ${FOCUSABLE}`)) {
      x.setAttribute("role", "menuitem");
      x.tabIndex = -1;
    }
    items()[0]?.focus();
  });
  useEffect(() => {
    if (was.current && !open) trigger.current?.focus();
    was.current = open;
  }, [open]);
  useEffect(() => {
    if (open !== "menu") return;
    const away = (x: PointerEvent): void => {
      const at = x.target instanceof Node ? x.target : null;
      if (!menu.current?.contains(at) && !trigger.current?.contains(at)) setOpen("");
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const move = (x: KeyboardEvent<HTMLDivElement>): void => {
    const all = items();
    const at = all.findIndex((el) => el === document.activeElement);
    const to =
      x.key === "ArrowDown"
        ? (at + 1) % all.length
        : x.key === "ArrowUp"
          ? (at - 1 + all.length) % all.length
          : x.key === "Home"
            ? 0
            : x.key === "End"
              ? all.length - 1
              : -1;
    if (x.key === "Escape" || x.key === "Tab") {
      if (x.key === "Escape") x.preventDefault();
      setOpen("");
      return;
    }
    if (to < 0) return;
    x.preventDefault();
    all[to]?.focus();
  };
  return (
    <div className="ev-more">
      <button
        ref={trigger}
        type="button"
        className="ev-pill ev-more-open"
        aria-haspopup={wide ? "menu" : "dialog"}
        aria-expanded={open !== ""}
        aria-controls={open === "menu" ? `ev-more-${e.key}` : undefined}
        onClick={() => setOpen(open ? "" : wide ? "menu" : "sheet")}
      >
        {t("更多工具")}
        <ChevronDown aria-hidden />
      </button>
      {open === "menu" ? (
        <div
          ref={menu}
          id={`ev-more-${e.key}`}
          className="ev-more-pop"
          role="menu"
          aria-label={t("更多工具")}
          tabIndex={-1}
          onKeyDown={move}
        >
          {tools.map(([icon, label, href]) => (
            <a key={href} role="menuitem" tabIndex={-1} className="ev-more-item" href={href} onClick={() => setOpen("")}>
              {icon}
              <span>{label}</span>
            </a>
          ))}
          <div className="ev-more-slot" role="none" onClick={() => setOpen("")} onKeyDown={() => undefined}>
            {toolbox}
            {recorder}
          </div>
        </div>
      ) : null}
      {open === "sheet" ? (
        <Sheet
          open
          onOpenChange={(on) => (on ? undefined : setOpen(""))}
          title={t("更多工具")}
          closeLabel={t("关闭")}
          className="ev-sheet ev-more-sheet"
        >
          {tools.map(([icon, label, href]) => (
            <Row key={href} icon={icon} title={label} href={href} />
          ))}
          {toolbox}
          {recorder}
        </Sheet>
      ) : null}
    </div>
  );
}
