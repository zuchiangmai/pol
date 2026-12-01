import { withFrom } from "@pol/contract/routes";
import type { DutyItem } from "@pol-market/events";
import type { SpacesBoard } from "./model.ts";

/** The holds not yet over that wait for a space officer, as one duty on the events home; undefined for anyone else or none waiting. */
export function spaceDutyOf(board: SpacesBoard): DutyItem | undefined {
  if (!board.loaded || !board.canManage) return undefined;
  const count = board.holds.filter((h) => h.standing === "wait" && h.end > board.now).length;
  return count > 0 ? { kind: "space-review", count, target: withFrom("/spaces/review", "/events") } : undefined;
}
