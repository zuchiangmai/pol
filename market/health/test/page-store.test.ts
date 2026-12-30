// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { describe, expect, it, vi } from "vitest";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import type { DbStatus } from "../src/client/db/client.ts";
import type { TakeState } from "../src/client/db/handoff.ts";
import { getDbKey } from "../src/client/db/key.ts";
import { boxOf } from "../src/client/lib/box.ts";
import type { InboxState } from "../src/client/lib/health/inbox.ts";
import type { Live as LanLive } from "../src/client/lib/health/sync/lan.ts";
import type { CanteenView } from "../src/client/meals/canteen.ts";
import { createPageStore, idbKv, type Kv, mapKv } from "../src/client/page-store.ts";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import { spaceScratch } from "../src/client/scratch.ts";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import { type Sinks, wire } from "../src/client/wire.ts";

function oneLockManager() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, fn: () => Promise<T>): Promise<T> {
      const run = (tails.get(name) ?? Promise.resolve()).then(fn, fn);
      tails.set(
        name,
        run.catch(() => {}),
      );
      return run;
    },
  };
}

function slowKv(): Kv & { raw: Map<string, unknown> } {
  const raw = new Map<string, unknown>();
  const kv = mapKv(raw);
  const later = () => new Promise((r) => setTimeout(r, 3));
  return {
    raw,
    get: async (k) => (await later(), kv.get(k)),
    put: async (k, v) => (await later(), kv.put(k, v)),
    delete: async (k) => (await later(), kv.delete(k)),
    clear: async () => (await later(), kv.clear()),
  };
}

function fakeIdb() {
  const silent = { left: 0, stopped: 0 };
  const page = { frozen: false, holding: 0 };
  const rows = new Map<string, unknown>();
  const opened: { db: Record<string, unknown>; open: boolean }[] = [];
  const later = (r: Record<string, unknown>, key: string) => setTimeout(() => (r[key] as (() => void) | undefined)?.(), 0);
  const request = (result: unknown) => ({ result });
  const factory = {
    open() {
      const it = { open: true, db: {} as Record<string, unknown> };
      it.db = {
        close: () => {
          it.open = false;
        },
        transaction: () => {
          if (!it.open) throw new DOMException("The database connection is closing.", "InvalidStateError");
          const t: Record<string, unknown> = {
            abort: () => silent.stopped++,
            commit: () => page.holding--,
            objectStore: () => ({
              get: (k: string) => request(rows.get(k)),
              put: (v: unknown, k: string) => request(rows.set(k, v) && k),
            }),
          };
          page.holding++;
          if (page.frozen) return t;
          if (silent.left > 0) silent.left--;
          else later(t, "oncomplete");
          return t;
        },
      };
      opened.push(it);
      const r = { result: it.db };
      later(r, "onsuccess");
      return r;
    },
  };
  const fire = (it: (typeof opened)[number] | undefined, on: string) => {
    const f = it?.db[on];
    if (typeof f !== "function") throw new Error(`no ${on}`);
    f();
  };
  return { idb: factory as object as IDBFactory, opened, fire, silent, page };
}

describe("the page's own store", () => {
  it("opens the browser's database again after the browser closed it or another page needs it", async () => {
    const { idb, opened, fire } = fakeIdb();
    const kv = idbKv(idb);
    await kv.put("a", 1);
    expect(await kv.get("a")).toBe(1);
    expect(opened).toHaveLength(1);

    (opened[0] as { open: boolean }).open = false;
    expect(await Promise.all([kv.get("a"), kv.get("a")])).toEqual([1, 1]);
    expect(opened).toHaveLength(2);

    fire(opened[1], "onclose");
    expect(await kv.get("a")).toBe(1);
    expect(opened).toHaveLength(3);

    fire(opened[2], "onversionchange");
    expect(opened[2]?.open).toBe(false);
    expect(await kv.get("a")).toBe(1);
    expect(opened).toHaveLength(4);
  });

  it("holds nothing in the browser's database once a page is frozen, so the page after it isn't kept waiting", async () => {
    const { idb, page } = fakeIdb();
    const kv = idbKv(idb);
    await kv.put("a", 1);
    page.frozen = true;
    void kv.get("a").catch(() => {});
    void kv.put("a", 2).catch(() => {});
    await new Promise((r) => setTimeout(r, 5));
    expect(page.holding).toBe(0);
  });

  it("opens the browser's database again when it stops answering, and gives up rather than wait for ever", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { idb, opened, silent } = fakeIdb();
      const kv = idbKv(idb);
      const put = kv.put("a", 1);
      await vi.advanceTimersByTimeAsync(10);
      await put;

      silent.left = 1;
      const read = kv.get("a");
      await vi.advanceTimersByTimeAsync(6_100);
      expect(await read).toBe(1);
      expect(silent.stopped).toBe(1);
      expect(opened.map((x) => x.open)).toEqual([false, true]);

      silent.left = 9;
      const never = kv.get("a").catch((e: DOMException) => e.name);
      await vi.advanceTimersByTimeAsync(12_200);
      expect(await never).toBe("TimeoutError");

      silent.left = 0;
      const again = kv.get("a");
      await vi.advanceTimersByTimeAsync(10);
      expect(await again).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the secret and the scratch across page loads, sealed: the plain value is nowhere in what is kept", async () => {
    const kv = mapKv();
    const a = createPageStore({ kv });
    expect(await a.fresh()).toBe(true);
    const secret = await a.secret();
    expect(secret).toHaveLength(32);
    await a.scratch.set("profile", JSON.stringify({ birth: "1990-05" }));
    const b = createPageStore({ kv });
    expect(await b.fresh()).toBe(false);
    expect(await b.secret()).toEqual(secret);
    expect(await b.scratch.get("profile")).toBe('{"birth":"1990-05"}');
    expect(await b.scratch.get("none")).toBeUndefined();
    await b.scratch.set("profile", undefined);
    expect(await b.scratch.get("profile")).toBeUndefined();
    await b.scratch.set("x", "1990-05");
    const kept = JSON.stringify([...(await Promise.all(["scratch:x", "secret"].map((k) => kv.get(k))))], (_k, v) =>
      v instanceof Uint8Array ? [...v] : v,
    );
    expect(kept).not.toContain("1990-05");
  });

  it("gives two tabs opening for the first time at once the same key and secret", async () => {
    const kv = slowKv();
    const locks = oneLockManager();
    const a = createPageStore({ kv, locks });
    const b = createPageStore({ kv, locks });
    const [sa, sb] = await Promise.all([a.secret(), b.secret()]);
    expect(sa).toEqual(sb);
    expect([await a.fresh(), await b.fresh()].sort()).toEqual([false, true]);
  });

  it("gives the same database key on every page load, whoever is signed in to pol (nothing here reads pol's identity)", async () => {
    const kv = mapKv();
    const keyOf = async () => {
      const s = createPageStore({ kv });
      return getDbKey({ scratch: spaceScratch(s.scratch), box: boxOf(() => s.secret()) }, undefined, async () => false);
    };
    const first = await keyOf();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await keyOf()).toBe(first);
  });

  it("never makes a new database key for a database that is already there", async () => {
    const s = createPageStore({ kv: mapKv() });
    const os = { scratch: spaceScratch(s.scratch), box: boxOf(() => s.secret()) };
    await expect(getDbKey(os, undefined, async () => true)).rejects.toThrow(/dbkey/);
    const k = await getDbKey(os, undefined, async () => false);
    expect(await getDbKey(os, undefined, async () => true)).toBe(k);
  });
});

describe("wiring Health to its own store", () => {
  const sinks = (): Sinks => ({
    db: cell<DbStatus>({ state: "idle" }),
    inbox: cell<InboxState>({ phase: "idle", index: 0, total: 0 }),
    scan: cell<ScanAsk | null>(null),
    take: cell<TakeState>("idle"),
    apple: cell<AppleState>({ s: "idle" }),
    lan: cell<LanLive>({ clock_off: false, peers: [] }),
    chat: cell<ChatRun | null>(null),
    rooms: cell<number>(0),
    canteen: cell<CanteenView>({ status: null, busy: false, fail: null }),
  });

  it("clears what the old storage left only when the store is new, once", async () => {
    const kv = mapKv();
    let cleared = 0;
    const shell = { go: () => {}, toast: () => {} };
    for (let i = 0; i < 2; i++) {
      const w = await wire({
        shell,
        sinks: sinks(),
        store: createPageStore({ kv }),
        clearOld: async () => void cleared++,
      });
      await w.deps.keys.registeredPk();
      w.stop();
    }
    expect(cleared).toBe(1);
  });

  it("stopping lets the AI worker go too", async () => {
    const w = await wire({
      shell: { go: () => {}, toast: () => {} },
      sinks: sinks(),
      store: createPageStore({ kv: mapKv() }),
      clearOld: async () => {},
    });
    let closed = 0;
    w.deps.ai.client.close = () => {
      closed++;
    };
    w.stop();
    expect(closed).toBe(1);
  });

  it("lets go of the database when another tab clears the data, and loads again when it says it's done", async () => {
    if (typeof BroadcastChannel === "undefined") return;
    let reloaded = 0;
    const w = await wire({
      shell: { go: () => {}, toast: () => {} },
      sinks: sinks(),
      store: createPageStore({ kv: mapKv() }),
      clearOld: async () => {},
      reload: () => void reloaded++,
    });
    let closed = 0;
    const close = w.deps.db.close;
    w.deps.db.close = (o) => (closed++, close(o));
    const other = new BroadcastChannel("health:device");
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
    };
    other.postMessage({ t: "wipe" });
    await until(() => closed > 0);
    expect(closed).toBe(1);
    expect(reloaded).toBe(0);
    other.postMessage({ t: "wiped" });
    await until(() => reloaded > 0);
    expect(reloaded).toBe(1);
    other.close();
    w.stop();
  });
});
