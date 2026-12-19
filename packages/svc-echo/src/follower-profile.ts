import { asObject } from "@pol/svc-kit";

export type FollowerObserver = (pf: string, handle: string, count: number, sourceId?: string) => void;

function decimal(value: unknown) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
  return typeof value === "string" && /^\d{1,32}$/.test(value) ? value : undefined;
}

export function observeFollowers(pf: "x" | "ins", handle: string, raw: unknown, report?: FollowerObserver): boolean {
  if (!report) return false;
  const user = asObject(raw);
  if (!user || user.unavailable || user.protected || user.isProtected || user.is_private || user.is_unpublished) return false;
  const name = pf === "x" ? (user.userName ?? user.screen_name ?? user.profile) : user.username;
  if (typeof name !== "string" || name.toLowerCase() !== handle.toLowerCase()) return false;
  const edge = pf === "ins" ? asObject(user.edge_followed_by)?.count : undefined;
  const value = pf === "x" ? (user.followers ?? user.followers_count ?? user.sub_count) : (user.follower_count ?? edge);
  const count = Number(decimal(value));
  if (!Number.isSafeInteger(count) || (edge != null && Number(decimal(edge)) !== count)) return false;
  const id = pf === "x" ? (user.id ?? user.rest_id) : (user.pk ?? user.id);
  const sourceId = decimal(id);
  if (id != null && !sourceId) return false;
  report(pf, handle.toLowerCase(), count, sourceId);
  return true;
}
