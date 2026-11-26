// @vitest-environment happy-dom
//
// pol: Health's own store (src/client/page-store.ts): the secret and scratch the page keeps itself, independent of
// pol's data spaces and of who is signed in, and the database key made from them. Every value is invented.

import { cell } from "@pol/app-kit";
import { describe, expect, it } from "vitest";
import type { AppleState } from "../src/client/apple-state.ts";
import type { DbStatus } from "../src/client/db/client.ts";
import type { TakeState } from "../src/client/db/handoff.ts";
import { getDbKey } from "../src/client/db/key.ts";
import { boxOf } from "../src/client/lib/box.ts";
import type { InboxState } from "../src/client/lib/health/inbox.ts";
import type { Live as LanLive } from "../src/client/lib/health/sync/lan.ts";
import { createPageStore, type Kv, mapKv } from "../src/client/page-store.ts";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import { spaceScratch } from "../src/client/scratch.ts";
import { type Sinks, wire } from "../src/client/wire.ts";
import type { HealthModel } from "../src/model.ts";

/** One Web Lock manager for the tabs of an origin: one holder per name at a time */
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

/** A slow map, as IndexedDB is: two tabs both read before either writes */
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

describe("the page's own store", () => {
  it("keeps the secret and the scratch across page loads, sealed: the plain value is nowhere in what is kept", async () => {
    const kv = mapKv();
    const a = createPageStore({ kv });
    expect(await a.fresh()).toBe(true);
    const secret = await a.secret();
    expect(secret).toHaveLength(32);
    await a.scratch.set("profile", JSON.stringify({ birth: "1990-05" }));
    // A new page load: the same store underneath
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
    // one of them made the store, the other found it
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
    // with no database there, it is made, and later found even though the database now exists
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
  });

  it("clears what the old storage left only when the store is new, once", async () => {
    const kv = mapKv();
    let cleared = 0;
    const model: HealthModel = {
      sources: {},
      secret: async () => {
        throw new Error("pol's data space must not be read");
      },
      scratch: {
        get: async () => {
          throw new Error("pol's data space must not be read");
        },
        set: async () => {
          throw new Error("pol's data space must not be read");
        },
      },
    };
    const shell = { go: () => {}, toast: () => {} };
    for (let i = 0; i < 2; i++) {
      const w = await wire({
        model,
        shell,
        sinks: sinks(),
        store: createPageStore({ kv }),
        clearOld: async () => void cleared++,
      });
      // the health account is made from the page's store, not pol's
      await w.deps.keys.registeredPk();
      w.stop();
    }
    expect(cleared).toBe(1);
  });

  it("lets go of the database when another tab clears the data, and loads again when it says it's done", async () => {
    if (typeof BroadcastChannel === "undefined") return;
    let reloaded = 0;
    const w = await wire({
      model: { sources: {}, secret: async () => new Uint8Array(32), scratch: { get: async () => undefined, set: async () => {} } },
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
