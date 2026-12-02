import { hostsEvent } from "@pol/app-kit";
import { Send } from "lucide-react";
import type { ReactNode } from "react";
import type { Ev, EventSlotOwner } from "../../model.ts";
import { hasApp, installAddress } from "../jit.ts";
import type { Kit } from "../kit.ts";
import { manageHome, Panel, Row } from "./ui.tsx";

/**
 * For a host while 发布 is not on this device: what it would write for the event (a warm-up post before, a recap thread
 * after), and the trip to the workshop to install it and back to this page.
 */
export function PostHint({ k, e, owner }: { readonly k: Kit; readonly e: Ev; readonly owner: EventSlotOwner }): ReactNode {
  const { t } = k;
  const recap = owner.surface === "recap";
  const due = recap ? owner.phase === "after" : owner.phase === "before" || owner.phase === "day";
  if (!due || k.closed !== undefined || !hostsEvent(owner.role) || hasApp(k.apps, "post")) return null;
  return (
    <Panel className="ev-post-hint">
      <Row
        icon={<Send aria-hidden />}
        title={recap ? t("安装「发布」，用本场资料写复盘连帖") : t("安装「发布」，发预热帖")}
        sub={t("在工坊装好后回到这里")}
        href={installAddress("post", manageHome(k, e))}
      />
    </Panel>
  );
}
