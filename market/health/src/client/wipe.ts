import type { Channel } from "./db/handoff.ts";
import { inTime } from "./lib/limits.ts";

export type WipeMsg = { t: "wipe" } | { t: "wiped" };
export const isWipeMsg = (x: unknown): x is WipeMsg =>
  !!x && typeof x === "object" && ((x as { t?: unknown }).t === "wipe" || (x as { t?: unknown }).t === "wiped");

export type WipeResult = { ok: true } | { ok: false; code: "busy" | "failed" };

export const WIPE_WORDS = "DELETE";
export const wipeConfirmed = (typed: string): boolean => typed.trim().toUpperCase() === WIPE_WORDS;

const STEP_MS = 10_000;
const RETRIES = [0, 300, 1_000, 2_000, 4_000];

export interface WipeDeps {
  channel: Pick<Channel, "postMessage"> | null;
  stopLan(): void;
  closeDb(): Promise<void>;
  clearDbs(): Promise<boolean>;
  clearStore(): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export async function wipe(d: WipeDeps): Promise<WipeResult> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  d.channel?.postMessage({ t: "wipe" } satisfies WipeMsg);
  d.stopLan();
  await inTime(d.closeDb(), STEP_MS).catch(() => {});
  let gone = false;
  for (const ms of RETRIES) {
    if (ms) await sleep(ms);
    if (await inTime(d.clearDbs(), STEP_MS).catch(() => false)) {
      gone = true;
      break;
    }
  }
  if (!gone) {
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

export async function clearOpfsHealth(): Promise<boolean> {
  const getDir = typeof navigator !== "undefined" ? navigator.storage?.getDirectory : undefined;
  if (typeof getDir !== "function") return true;
  const root = await getDir.call(navigator.storage).catch(() => null);
  const health = root ? await root.getDirectoryHandle("health").catch(() => null) : null;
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
