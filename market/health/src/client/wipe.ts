// pol: 「清空数据」 (owner, 2026-11-26): everything Health keeps on this device is deleted, as on a fresh install: the
// database files in OPFS (every record), and the page's own store (page-store.ts: the database key, the health
// account, links, LAN sync's bookkeeping, the profile, WHOOP). Other devices keep what they have; the OCR model the
// browser downloaded is not the person's data and stays.
//
// Other tabs of Health are told first, on the tabs' channel: they close their database and stop LAN sync, so its
// files can be deleted, and load again once this tab says it is done. A tab that can't hear (a frozen background
// tab on a phone) keeps its files open: deleting them fails, nothing more is deleted, and the person is asked to
// close it. The database files go before the store: a store without files makes an empty database on the next load,
// files without a store could never be opened again.

import type { Channel } from "./db/handoff.ts";

/** What one tab says to the others: a wipe has started (close everything), or is done (load again) */
export type WipeMsg = { t: "wipe" } | { t: "wiped" };
export const isWipeMsg = (x: unknown): x is WipeMsg =>
  !!x && typeof x === "object" && ((x as { t?: unknown }).t === "wipe" || (x as { t?: unknown }).t === "wiped");

export type WipeResult = { ok: true } | { ok: false; code: "busy" | "failed" };

/** The word the person types to confirm, the same in every language (owner, 2026-11-26: short, in English); nothing
    is deleted without it. Case doesn't matter: phone keyboards capitalise the first letter */
export const WIPE_WORDS = "DELETE";
export const wipeConfirmed = (typed: string): boolean => typed.trim().toUpperCase() === WIPE_WORDS;

/** Tries to delete the database files again after these waits (ms): another tab lets go of them a little later */
const RETRIES = [0, 300, 1_000, 2_000, 4_000];

export interface WipeDeps {
  /** The tabs' channel, null where there is none */
  channel: Pick<Channel, "postMessage"> | null;
  stopLan(): void;
  /** Closes this tab's database; ends once its worker has let go of the files */
  closeDb(): Promise<void>;
  /** Deletes every database file; false while some are still held open */
  clearDbs(): Promise<boolean>;
  clearStore(): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export async function wipe(d: WipeDeps): Promise<WipeResult> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  d.channel?.postMessage({ t: "wipe" } satisfies WipeMsg);
  d.stopLan();
  await d.closeDb();
  let gone = false;
  for (const ms of RETRIES) {
    if (ms) await sleep(ms);
    if (await d.clearDbs().catch(() => false)) {
      gone = true;
      break;
    }
  }
  if (!gone) {
    /* the other tabs may load again: nothing of theirs was deleted */
    d.channel?.postMessage({ t: "wiped" } satisfies WipeMsg);
    return { ok: false, code: "busy" };
  }
  try {
    await d.clearStore();
  } catch {
    return { ok: false, code: "failed" };
  } finally {
    d.channel?.postMessage({ t: "wiped" } satisfies WipeMsg);
  }
  return { ok: true };
}

/** Deletes everything under OPFS `health/` (each database's directory); false if some of it is still held open.
    Where the page has no OPFS nothing was kept there */
export async function clearOpfsHealth(): Promise<boolean> {
  const getDir = typeof navigator !== "undefined" ? navigator.storage?.getDirectory : undefined;
  if (typeof getDir !== "function") return true;
  const root = await getDir.call(navigator.storage);
  const health = await root.getDirectoryHandle("health").catch(() => null);
  if (!health) return true;
  const names: string[] = [];
  for await (const name of health.keys()) names.push(name);
  let all = true;
  for (const name of names) {
    try {
      await health.removeEntry(name, { recursive: true });
    } catch {
      all = false;
    }
  }
  return all;
}
