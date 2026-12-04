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
  if (status.link === "down") return { text: tPassport("Offline"), tone: "quiet" };
  if (status.link === "back") return { text: tShell("Connecting…"), tone: "quiet" };
  if (status.held === "unregistered") return { text: tShell("Identity not registered"), tone: "bad" };
  if (status.held === "registering")
    return waited ? { text: tShell("Registering with PLC…", { $ctx: "status line" }), tone: "busy" } : undefined;
  if (status.pending > 0 && waited)
    return { text: tShell("Sending {n, plural, one {# item} other {# items}}…", { n: status.pending }), tone: "busy" };
  return undefined;
}

const updatedAt = (syncedAt: number, now: number): string => tShell("Updated {time}", { time: clockOf(syncedAt, now) });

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
  if (status.link === "down") parts.push(tPassport("Offline"), ...(status.syncedAt === undefined ? [] : [updatedAt(status.syncedAt, now)]));
  else if (status.link === "retrying" || status.link === "back") parts.push(tShell("Connecting…"));
  if (status.link !== "down" && status.held === "unregistered") parts.push(tShell("Identity not registered"));
  if (status.pending > 0) parts.push(tShell("{n, plural, one {# item} other {# items}} not sent", { n: status.pending }));
  if ((status.cut?.length ?? 0) > 0) parts.push(tShell("Showing recent records only"));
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
  const parked = pending > 0 ? { parked: pending } : {};
  if (status.link === "down") return { text: old, flow: "off", ...parked };
  if (status.link === "back") return { text: old, flow: "seek", ...parked };
  if (status.first) return { text: tShell("Syncing…"), flow: "both", progress: status.first.of ? status.first.done / status.first.of : 0 };
  if (status.held === "unregistered") return pending > 0 ? { text: "", flow: "wait", ...parked } : undefined;
  if (pending > 0 && waited && status.held === undefined) return { text: "", flow: "send" };
  return undefined;
}
