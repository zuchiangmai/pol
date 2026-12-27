import { afterEach, expect, test, vi } from "vitest";
import { createPageStore, mapKv } from "../src/client/page-store.ts";
import { clearOpfsHealth, type WipeDeps, wipe } from "../src/client/wipe.ts";

function rig(held: number) {
  const log: string[] = [];
  let tries = 0;
  const d: WipeDeps = {
    channel: { postMessage: (m) => void log.push(`tell ${(m as { t: string }).t}`) },
    stopLan: () => void log.push("stop lan"),
    closeDb: async () => void log.push("close db"),
    clearDbs: async () => {
      tries++;
      log.push("clear dbs");
      return tries > held;
    },
    clearStore: async () => void log.push("clear store"),
    sleep: async () => {},
  };
  return { d, log };
}

test("tells the other tabs, lets go of the database, then deletes the files and only then the store", async () => {
  const { d, log } = rig(0);
  expect(await wipe(d)).toEqual({ ok: true });
  expect(log).toEqual(["tell wipe", "stop lan", "close db", "clear dbs", "clear store", "tell wiped"]);
});

test("waits for another tab to let go of the files, and tries again", async () => {
  const { d, log } = rig(2);
  expect(await wipe(d)).toEqual({ ok: true });
  expect(log.filter((l) => l === "clear dbs")).toHaveLength(3);
  expect(log.at(-2)).toBe("clear store");
});

test("a tab that never lets go: the store is kept, the person is told, the other tabs may load again", async () => {
  const { d, log } = rig(99);
  expect(await wipe(d)).toEqual({ ok: false, code: "busy" });
  expect(log).not.toContain("clear store");
  expect(log.at(-1)).toBe("tell wiped");
});

test("the page's store forgets everything, its key too: the next load starts a new store with a new secret", async () => {
  const kv = mapKv();
  const a = createPageStore({ kv });
  await a.fresh();
  const before = await a.secret();
  await a.scratch.set("dbkey", '"k"');
  await a.clear();
  const b = createPageStore({ kv });
  expect(await b.fresh()).toBe(true);
  expect(await b.scratch.get("dbkey")).toBeUndefined();
  expect(await b.secret()).not.toEqual(before);
});

afterEach(() => vi.unstubAllGlobals());

test("clearing finds nothing to delete where the browser refuses its storage, as Safari private browsing does", async () => {
  vi.stubGlobal("navigator", { storage: { getDirectory: () => Promise.reject(new DOMException("transient", "UnknownError")) } });
  expect(await clearOpfsHealth()).toBe(true);
});

test("files that never answer end the clearing instead of leaving the page waiting", async () => {
  vi.useFakeTimers();
  try {
    const { d, log } = rig(0);
    const done = wipe({ ...d, closeDb: () => new Promise(() => {}), clearDbs: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await done).toEqual({ ok: false, code: "busy" });
    expect(log.at(-1)).toBe("tell wiped");
  } finally {
    vi.useRealTimers();
  }
});
