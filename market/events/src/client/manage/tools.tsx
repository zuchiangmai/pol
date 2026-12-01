import { withFrom } from "@pol/contract/routes";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronDown, Pencil, Settings2, Users } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import type { Ev } from "../../model.ts";
import type { Kit } from "../kit.ts";
import { manageHome, Row, useManageOwner } from "./ui.tsx";

/** 更多工具: the day's less used tools, a popover on a wide page and a bottom sheet on a narrow one. */
export function MoreTools({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const { t } = k;
  const owner = useManageOwner(k, e, "live");
  const [open, setOpen] = useState(false);
  const first = useRef<HTMLAnchorElement>(null);
  const wide = k.a.wide();
  const home = manageHome(e);
  const tools: [ReactNode, string, string][] = [
    [<Users key="i" aria-hidden />, t("名单", { $ctx: "管理页的标签：报名的人" }), `${home}/guests`],
    [<Settings2 key="i" aria-hidden />, t("本场能力设置"), `${home}/settings`],
    [<Pencil key="i" aria-hidden />, t("编辑活动内容"), withFrom(`/events/${e.id}/edit`, home)],
  ];
  const toolbox = open ? k.renderSlot("events.toolbox", owner) : null;
  const trigger = (
    <button
      type="button"
      className="ev-pill ev-more-open"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={
        wide
          ? undefined
          : (x) => {
              x.currentTarget.focus();
              setOpen(true);
            }
      }
    >
      {t("更多工具")}
      <ChevronDown aria-hidden />
    </button>
  );
  if (!wide)
    return (
      <div className="ev-more">
        {trigger}
        {open ? (
          <Sheet tone="warm" open onOpenChange={setOpen} title={t("更多工具")} closeLabel={t("关闭")} className="ev-sheet ev-more-sheet">
            {tools.map(([icon, label, href]) => (
              <Row key={href} icon={icon} title={label} href={href} />
            ))}
            {toolbox}
          </Sheet>
        ) : null}
      </div>
    );
  return (
    <div className="ev-more">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent
          tone="warm"
          className="ev-sheet ev-more-pop"
          aria-label={t("更多工具")}
          onOpenAutoFocus={(x) => {
            x.preventDefault();
            first.current?.focus();
          }}
        >
          {tools.map(([icon, label, href], i) => (
            <PopoverClose key={href} asChild>
              <a ref={i === 0 ? first : undefined} className="ev-more-item" href={href}>
                {icon}
                <span>{label}</span>
              </a>
            </PopoverClose>
          ))}
          <div className="ev-more-slot">{toolbox}</div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
