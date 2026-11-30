import { Send } from "lucide-react";
import type { ReactNode } from "react";
import type { Ev, EventRole, EventSlotOwner } from "../../model.ts";
import { capabilityOn, hasApp, installAddress } from "../jit.ts";
import type { Kit } from "../kit.ts";
import { manageHome, Panel, Row } from "./ui.tsx";

const HOSTS: ReadonlySet<EventRole> = new Set(["host", "steward"]);

/**
 * For a host while 发布 is not on this device: what it would write for the event (a warm-up post before, a recap thread
 * after), and the trip to the workshop to install it, back to this page, or to the settings while it is off here.
 */
export function PostHint({ k, e, owner }: { readonly k: Kit; readonly e: Ev; readonly owner: EventSlotOwner }): ReactNode {
  const { t } = k;
  const recap = owner.surface === "recap";
  const due = recap ? owner.phase === "after" : owner.phase === "before" || owner.phase === "day";
  if (!due || k.closed !== undefined || !HOSTS.has(owner.role) || hasApp(k.apps, "post")) return null;
  const on = capabilityOn(e, "post");
  const back = on ? manageHome(e) : `/events/${e.id}/manage/settings`;
  return (
    <Panel className="ev-post-hint">
      <Row
        icon={<Send aria-hidden />}
        title={recap ? t("安装「发布」，用本场资料写复盘连帖") : t("安装「发布」，发预热帖")}
        sub={on ? t("在工坊装好后回到这里") : t("装好后在设置里为这场开启「发布」")}
        href={installAddress("post", back)}
      />
    </Panel>
  );
}
