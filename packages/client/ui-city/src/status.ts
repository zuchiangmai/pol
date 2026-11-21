// What the shell says about the way to the city's host, in the person's
// words: the word beside the city's mark, the line under a page's bar, and
// the one line the city's sheet says about the link. The city's model
// (state.ts) folds sync/status into them; the components draw them.
//
// The page works from what the device holds, so most of the time there is
// nothing to say and nothing is shown. A few things get a word beside the
// mark: there is no way to the city (「离线」; the page goes on working),
// records are on their way (「正在发送 2 项」), and the directory does not
// have the person's identity (「身份未注册」, or 「正在 PLC 注册」 while the
// device registers it again). Under a page's bar, a thin line moves while
// the device and the city fill in each other's records (「同步中」 on a first
// read), stands dashed while the city cannot be reached (「更新于 今天
// 21:24」), and is gone the rest of the time. What one record waits for is
// said on that record, in the page that lists it.
//
// The way is the one the page says, held steady (steady.ts): `back` is a way
// that came back and is not believed yet, said 「正在连接…」 beside the mark,
// with the dashed line moving towards the city.

import type { SyncStatus } from "@pol/device";
import { clockOpts, domain, fmt } from "@pol/ui/words";
import type { CityLine, Flow } from "./model.ts";

export type { Flow };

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

/** A time as a person says it on the day `now`, in the person's language: 今天 21:24, 昨天 21:24, 11月16日 21:24. */
export function clockOf(at: number, now: number): string {
  const clock = fmt.time(at);
  const day = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tShell("今天 {time}", { time: clock });
  if (days === 1) return tShell("昨天 {time}", { time: clock });
  return fmt.dateTime(at, { month: "short", day: "numeric", ...clockOpts() });
}

/** How old what the device holds is while the city cannot be reached: 更新于 今天 21:24. */
const updatedAt = (syncedAt: number, now: number): string => tShell("更新于 {time}", { time: clockOf(syncedAt, now) });

/**
 * What the city's sheet says about the link; undefined when all is as it should be, which is most of the time.
 * One line: 离线 with how old what is here is, 正在连接…, and what has not been sent.
 */
export function noteOf(status: Said<"link" | "syncedAt" | "pending"> & Partial<Pick<SyncStatus, "held">>, now: number): string | undefined {
  const parts: string[] = [];
  if (status.link === "down") parts.push(tPassport("离线"), ...(status.syncedAt === undefined ? [] : [updatedAt(status.syncedAt, now)]));
  else if (status.link === "retrying" || status.link === "back") parts.push(tShell("正在连接…"));
  if (status.link !== "down" && status.held === "unregistered") parts.push(tShell("身份未注册"));
  if (status.pending > 0) parts.push(tShell("{n, number} 项未发送", { n: status.pending }));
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
