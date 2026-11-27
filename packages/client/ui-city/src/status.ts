import type { SyncStatus } from "@pol/device";
import { domain } from "@pol/locale/words";
import { clockOf } from "@pol/ui/helpers";
import type { CityLine, Flow } from "./model.ts";

export type { Flow };
export { clockOf };

const tShell = domain("pol-shell");
const tPassport = domain("passport");

/** The way to the city as the page says it: the link's own states, and `back` for a way that came back and is not believed yet. */
export type Way = SyncStatus["link"] | "back";

/** A status as the page says it: the link's state replaced by the steady way. */
type Said<K extends keyof SyncStatus> = Omit<Pick<SyncStatus, K>, "link"> & { readonly link: Way };

/** What wordOf says: the word, and its tone; `bad` for something only the person can put right. */
export interface StatusWord {
  readonly text: string;
  readonly tone: "quiet" | "busy" | "bad";
}

/**
 * The word beside the city's mark; undefined when there is nothing a person needs to know.
 * `waited`: the records on their way have been so for a moment (most are gone before anyone could read a word).
 */
export function wordOf(status: Said<"link" | "pending"> & Partial<Pick<SyncStatus, "held">>, waited: boolean): StatusWord | undefined {
  if (status.link === "down") return { text: tPassport("离线"), tone: "quiet" };
  if (status.link === "back") return { text: tShell("正在连接…"), tone: "quiet" };
  // The directory does not have the person's identity (ctx.registration): nothing they write is sent until it is
  // registered again, so that is what is said, not how many records wait.
  if (status.held === "unregistered") return { text: tShell("身份未注册"), tone: "bad" };
  if (status.held === "registering") return waited ? { text: tShell("正在 PLC 注册"), tone: "busy" } : undefined;
  if (status.pending > 0 && waited) return { text: tShell("正在发送 {n, number} 项", { n: status.pending }), tone: "busy" };
  return undefined;
}

/** How old what the device holds is while the city cannot be reached: 更新于 今天 21:24. */
const updatedAt = (syncedAt: number, now: number): string => tShell("更新于 {time}", { time: clockOf(syncedAt, now) });

/**
 * What the city's sheet says about the link; undefined when all is as it should be, which is most of the time.
 * One line: 离线 with how old what is here is, 正在连接…, what has not been sent, and that only the newest records
 * are here when the city holds more of a set than one reading takes (the device's `status().cut`): its pages show
 * the newest and leave the oldest out.
 */
export function noteOf(
  status: Said<"link" | "syncedAt" | "pending"> & Partial<Pick<SyncStatus, "held" | "cut">>,
  now: number,
): string | undefined {
  const parts: string[] = [];
  if (status.link === "down") parts.push(tPassport("离线"), ...(status.syncedAt === undefined ? [] : [updatedAt(status.syncedAt, now)]));
  else if (status.link === "retrying" || status.link === "back") parts.push(tShell("正在连接…"));
  if (status.link !== "down" && status.held === "unregistered") parts.push(tShell("身份未注册"));
  if (status.pending > 0) parts.push(tShell("{n, number} 项未发送", { n: status.pending }));
  if ((status.cut?.length ?? 0) > 0) parts.push(tShell("只显示最近的记录"));
  return parts.length ? parts.join(" · ") : undefined;
}

/** The line under a page's bar; undefined when the page is as new as the city and nothing is on its way. */
export function lineOf(
  status: Said<"link" | "syncedAt" | "first"> & Partial<Pick<SyncStatus, "pending" | "held">>,
  now: number,
  waited = false,
): CityLine | undefined {
  const old = status.syncedAt === undefined ? "" : updatedAt(status.syncedAt, now);
  const pending = status.pending ?? 0;
  // Records written here wait at this device's end of the road, one dot each, while they cannot leave.
  const parked = pending > 0 ? { parked: pending } : {};
  if (status.link === "down") return { text: old, flow: "off", ...parked };
  // What is here is still as old as it was while the way was gone, until the way is believed and the city is asked.
  if (status.link === "back") return { text: old, flow: "seek", ...parked };
  // The word beside the city's mark already says how many records are on their way; the line only moves.
  if (status.first) return { text: tShell("同步中"), flow: "both", progress: status.first.of ? status.first.done / status.first.of : 0 };
  // Held (the person's identity is not in the directory): nothing leaves; what was written waits at this end.
  if (status.held === "unregistered") return pending > 0 ? { text: "", flow: "wait", ...parked } : undefined;
  if (pending > 0 && waited && status.held === undefined) return { text: "", flow: "send" };
  return undefined;
}
