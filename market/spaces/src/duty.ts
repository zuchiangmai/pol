import { withFrom } from "@pol/contract/routes";
import type { DutyItem } from "@pol-market/events";
import type { SpacesBoard } from "./model.ts";

export function spaceDutyOf(board: SpacesBoard): DutyItem | undefined {
  if (!board.loaded || !board.canManage) return undefined;
  const count = board.holds.filter((h) => {
    if (h.standing !== "wait" || h.end <= board.now) return false;
    return board.accessBySpace ? board.accessBySpace.get(h.space)?.canManage === true : board.canManage;
  }).length;
  return count > 0 ? { kind: "space-review", count, target: withFrom("/spaces/review", "/events") } : undefined;
}
