import type { SyncStatus } from "@pol/device";
import { domain } from "@pol/locale/words";
import { clockOf } from "@pol/ui/helpers";
import type { CityLine, Flow } from "./model.ts";

export type { Flow };
export { clockOf };

const tShell = domain("pol-shell");
const tPassport = domain("passport");

export type Way = SyncStatus["link"] | "back";

type Said<K extends keyof SyncStatus> = Omit<Pick<SyncStatus, K>, "link"> & { readonly link: Way };

export interface StatusWord {
  readonly text: string;
  readonly tone: "quiet" | "busy" | "bad";
}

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
