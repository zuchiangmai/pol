import { describe, expect, it } from "vitest";
import { createLibrarySync } from "../src/client/library/library-sync.ts";
import type { PackRpc } from "../src/client/library/pack-flow.ts";

const NOW = Date.UTC(2026, 11, 9, 4);

const rpcOf = (calls: string[]): PackRpc => ({
  libPacks: async () => [],
  libCatalog: async () => null,
  libSaveCatalog: async () => {},
  libPackBegin: async () => {},
  libPackFile: async () => 1,
  libPackMembers: async () => [],
  libPackDone: async () => true,
  libPackState: async () => {},
  libPackDrop: async () => 0,
  libPackRemove: async () => {},
  libSubs: async () => {
    calls.push("subs");
    return [];
  },
});

describe("background library sync", () => {
  it("waits for the database, runs one sync at a time, and runs a forced one after the current", async () => {
    const calls: string[] = [];
    const fetched: string[] = [];
    let ready = false;
    const readyFns = new Set<() => void>();
    const s = createLibrarySync({
      rpc: rpcOf(calls),
      net: {
        base: "https://api.example",
        fetch: (async (u: string | URL | Request) => {
          fetched.push(String(u));
          return new Response("{}", { status: 503 });
        }) as typeof fetch,
      },
      now: () => NOW,
      ready: () => ready,
      onReady: (fn) => {
        readyFns.add(fn);
        return () => readyFns.delete(fn);
      },
      autoOff: async () => [],
      online: () => () => {},
    });
    const stop = s.run();
    expect(await s.sync()).toBeNull();
    expect(fetched).toEqual([]);
    ready = true;
    for (const fn of readyFns) fn();
    await new Promise((r) => setTimeout(r, 0));
    calls.length = 0;
    fetched.length = 0;
    const a = s.sync();
    const b = s.sync();
    const c = s.sync(true);
    expect(b).toBe(c);
    expect(await a).toEqual({ fetched: false, installed: [], removed: [], failed: [] });
    await b;
    expect(calls).toEqual(["subs", "subs"]);
    expect(fetched.length).toBe(2);
    expect(fetched.every((u) => u === "https://api.example/h/1/lib/index")).toBe(true);
    expect(s.last()).toEqual({ fetched: false, installed: [], removed: [], failed: [] });
    stop();
    expect(readyFns.size).toBe(0);
  });
});
