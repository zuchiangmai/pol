import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Ev } from "../../model.ts";
import type { Kit } from "../kit.ts";
import { useManageOwner } from "./ui.tsx";

/**
 * 更多工具: the tools other apps add to the day, a popover on a wide page and a bottom sheet on a narrow one. The
 * tabs already lead to the roster, settings and editing, so it lists none of them, and it is not drawn when no app
 * adds a tool: a hidden copy of the toolbox tells the page's styles whether there is one.
 */
export function MoreTools({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const { t } = k;
  const owner = useManageOwner(k, e, "live");
  const [open, setOpen] = useState(false);
  const wide = k.a.wide();
  const probe = (
    <div className="ev-more-probe" hidden>
      {k.renderSlot("events.toolbox", owner)}
    </div>
  );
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
      {t("More tools")}
      <ChevronDown aria-hidden />
    </button>
  );
  if (!wide)
    return (
      <div className="ev-more ev-more-tools">
        {trigger}
        {probe}
        {open ? (
          <Sheet tone="warm" open onOpenChange={setOpen} title={t("More tools")} closeLabel={t("Close")} className="ev-sheet ev-more-sheet">
            <div className="ev-more-slot">{toolbox}</div>
          </Sheet>
        ) : null}
      </div>
    );
  return (
    <div className="ev-more ev-more-tools">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent tone="warm" className="ev-sheet ev-more-pop" aria-label={t("More tools")}>
          <div className="ev-more-slot">{toolbox}</div>
        </PopoverContent>
      </Popover>
      {probe}
    </div>
  );
}
