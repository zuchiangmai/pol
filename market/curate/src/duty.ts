import type { DutyItem } from "@pol/contract/duty";
import { withFrom } from "@pol/contract/routes";
import type { CurateSnap } from "./model.ts";

/** The events waiting for a reviewer, as one duty on the events home; undefined for anyone else or none waiting. */
export function eventDutyOf(snap: CurateSnap): DutyItem | undefined {
  if (!snap.loaded || snap.office === "" || snap.city === null) return undefined;
  let count = 0;
  for (const e of snap.world.values()) if (e.review === "wait" && e.trash === null && e.scope !== "link") count += 1;
  return count > 0 ? { kind: "event-review", count, target: withFrom(`/curate/${snap.city.id}/inbox`, "/events") } : undefined;
}
