// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { beforeAll, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import { Share } from "../src/client/export/share.tsx";
import { Identity } from "../src/client/identity.tsx";
import { LinkGive, LinkJoin } from "../src/client/link/link.tsx";
import type { Received } from "../src/client/link/link-flow.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import { CloudRow, whoopCloud } from "../src/client/sources/cloud.tsx";
import { SourcePage } from "../src/client/sources/sources.tsx";
import { SyncPage } from "../src/client/sync-page.tsx";
import { liveOf, mount, openDeps, quietBackend, roots, settle, setupHealthTestEnv, standInApi, wired } from "./health-harness.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"])));
setupHealthTestEnv();
beforeAll(async () => {
  await applyLanguages(["en"]);
});

const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name);
const press = async (name: string) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}: ${document.body.textContent}`);
  await act(async () => b.click());
  await settle();
};
const withRpc = (deps: Deps, patch: Partial<Deps["db"]["rpc"]>) => {
  const rpc = new Proxy(deps.db.rpc, { get: (t, k) => Reflect.get(k in patch ? patch : t, k) });
  deps.db = { ...deps.db, rpc };
};
const got: Received = { amk: new Uint8Array(32).fill(5), account: "e".repeat(64), check: "1234 5678" };

async function joining(patch: (deps: Deps) => void) {
  const { deps } = await openDeps();
  await deps.account.get(true);
  const done: string[] = [];
  deps.link = { ...deps.link, wait: async () => ({ ok: true, got }), adopt: async () => void done.push("adopt") };
  deps.forgetAccount = async () => void done.push("forget");
  for (const k of ["fd", "bike", "dynamo"] as const)
    deps[k].catchUp = async () => {
      done.push(k);
      return { taken: 0, following: false, failed: false };
    };
  deps.seca.pending = async () => {
    done.push("seca");
    return null;
  };
  patch(deps);
  mount(<LinkJoin deps={deps} back={() => done.push("back")} />);
  await settle(6);
  return { deps, done };
}

test("taking over another identity first fetches what the old one still has waiting, once", async () => {
  const { done } = await joining((deps) => {
    deps.inbox.pollOnce = async () => {
      throw new Error("offline");
    };
  });
  await press("They match, connect");
  expect(done).toEqual(["fd", "bike", "dynamo", "seca", "adopt", "forget"]);
  expect(document.body.textContent).toContain("Connected. Both devices now use the same identity code.");
});

test("leaving while that is still going on keeps this device's identity", async () => {
  let release: () => void = () => {};
  const { done } = await joining((deps) => {
    deps.inbox.pollOnce = async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { status: "done", saved: 0, seen: 0, dropped: 0 };
    };
  });
  await press("They match, connect");
  expect(button("They match, connect")).toBeUndefined();
  await press("Cancel");
  expect(done).toEqual(["back"]);
  for (const root of roots.splice(0)) act(() => root.unmount());
  release();
  await settle(6);
  expect(done).not.toContain("adopt");
});

test("a link that breaks off says so and can be started again", async () => {
  const { deps } = await openDeps();
  deps.qr = async () => {
    throw new Error("no canvas");
  };
  mount(<LinkJoin deps={deps} back={() => {}} />);
  await settle(6);
  expect(document.body.textContent).toContain("Couldn’t finish. Try again.");
  expect(button("Start Again")).toBeDefined();
});

test("handing over an identity that can't be sent says so", async () => {
  const { deps } = await openDeps();
  deps.scan = (_title, _hint, onCode) => void onCode("code");
  deps.link = {
    ...deps.link,
    read: () => ({ channel: "c", pk: new Uint8Array(32) }),
    give: async () => {
      throw new Error("sealed");
    },
  };
  mount(<LinkGive deps={deps} back={() => {}} />);
  await press("Scan the new device’s connection code");
  await press("Continue");
  expect(document.body.textContent).toContain("Couldn’t finish. Try again.");
});

test("the identity code page ends in a message when the code can't be made", async () => {
  const { deps } = await openDeps();
  deps.canRegister = true;
  deps.keys = {
    ...deps.keys,
    identityCode: async () => {
      throw new Error("storage");
    },
  };
  mount(<Identity deps={deps} onShown={() => {}} back={() => {}} />);
  await settle();
  expect(document.body.textContent).toContain("Couldn’t register. Try again later.");
  expect(button("Try Again")).toBeDefined();
});

test("after linking, the key is registered, and again on the next poll if that failed; LAN sync starts over", async () => {
  const backend = quietBackend();
  let up = false;
  const asked: string[] = [];
  backend.fetch = async (input) => {
    asked.push(new URL(String(input), "https://x.test").pathname);
    if (!up) throw new Error("offline");
    return new Response("{}", { status: 200 });
  };
  const deps = await wired({ go: () => {}, toast: () => {} }, standInApi().api, backend);
  let refreshed = 0;
  deps.lan.refresh = () => void refreshed++;
  await deps.account.adopt(got.amk);
  expect(refreshed).toBe(1);
  await deps.forgetAccount();
  await settle();
  expect(asked.filter((p) => p.endsWith("/h/1/key"))).toHaveLength(1);
  expect(await deps.keys.registeredPk()).toBeNull();
  up = true;
  await deps.inbox.pollOnce();
  expect(await deps.keys.registeredPk()).not.toBeNull();
});

test("a spreadsheet export that can't read the data offers to try again instead of showing no data", async () => {
  const { deps } = await openDeps();
  const read = deps.db.rpc.exportCounts;
  let fail = true;
  withRpc(deps, { exportCounts: async (a) => (fail ? Promise.reject(new Error("busy")) : read(a)) });
  mount(<Share deps={deps} ready back={() => {}} />);
  await settle();
  expect(document.body.textContent).toContain("Can’t read the data.");
  expect(document.body.textContent).not.toContain("No data in this period");
  fail = false;
  await press("Try Again");
  expect(document.body.textContent).toContain("No data in this period");
});

test("choosing not to sync for now shows how to resume right away", async () => {
  const { deps } = await openDeps();
  const device = "a".repeat(32);
  deps.lan.live = () => ({
    clock_off: false,
    peers: [{ device, name: "", state: "asking", asking: { ask: "erase", imports: 30, rows: 900 } }],
  });
  deps.lan.answer = async () => {
    await deps.sync.update((s) => {
      s.paused = true;
    });
  };
  mount(
    <LiveCtx.Provider value={liveOf(deps)}>
      <SyncPage deps={deps} back={() => {}} />
    </LiveCtx.Provider>,
  );
  await settle();
  expect(button("Resume Syncing")).toBeUndefined();
  await press("Don’t Sync for Now");
  expect(button("Resume Syncing")).toBeDefined();
});

test("connecting again after the authorization expired needs no new Client ID or Secret", async () => {
  const { deps } = await openDeps();
  const begun: string[][] = [];
  deps.whoop = {
    ...deps.whoop,
    status: async () => ({ state: "reauth", clientId: "id-1" }),
    begin: async (id, secret) => {
      begun.push([id, secret]);
      return "https://example.test/auth";
    },
  };
  deps.leave = () => {};
  mount(<CloudRow deps={deps} cloud={whoopCloud(deps)} changed={() => {}} />);
  await settle();
  await act(async () => (document.querySelector("button") as HTMLButtonElement).click());
  await settle();
  await press("Connect WHOOP");
  expect(begun).toEqual([["id-1", ""]]);
});

test("deleting all of a provider's data disconnects it first, and names that provider", async () => {
  const { deps } = await openDeps();
  await deps.db.rpc.importLink({
    connector: "oura",
    userId: "u-1",
    rows: [{ metric: "loinc:8867-4", start_ms: Date.UTC(2026, 10, 18, 3), tz_min: 480, value: 61 }],
  });
  const order: string[] = [];
  const erase = deps.db.rpc.eraseSource;
  deps.oura = { ...deps.oura, disconnect: async () => void order.push("disconnect") };
  withRpc(deps, {
    eraseSource: async (a) => {
      order.push("erase");
      return erase(a);
    },
  });
  mount(<SourcePage deps={deps} ready connector="oura" back={() => {}} changed={() => {}} />);
  await settle(5);
  expect(document.body.textContent).toContain("Oura");
  expect(document.body.textContent).not.toContain("WHOOP");
  await press("Delete All and Disconnect");
  expect(document.body.textContent).toContain("and Oura disconnected");
  await press("Delete");
  await press("Delete");
  expect(order).toEqual(["disconnect", "erase"]);
});

test("a synced batch shows sleep as hours and minutes, and names every reading", async () => {
  const { deps } = await openDeps();
  const at = Date.UTC(2026, 10, 18, 3);
  await deps.db.rpc.importLink({
    connector: "whoop",
    userId: "u-1",
    rows: [
      { metric: "x:daily_deep_sleep", start_ms: at, tz_min: 480, value: 5_460_000, unit: "ms" },
      { metric: "x:hrv_rmssd", start_ms: at, tz_min: 480, value: 41.123456, unit: "ms" },
      { metric: "x:daily_sleep_avg_hrv", start_ms: at, tz_min: 480, value: 38, unit: "ms" },
    ],
  });
  mount(<SourcePage deps={deps} ready connector="whoop" back={() => {}} changed={() => {}} />);
  await settle(5);
  await act(async () => (document.querySelector(".h-rows button") as HTMLButtonElement).click());
  await settle(5);
  const rows = [...document.querySelectorAll(".h-batch-i")].map((r) => [...r.children].slice(0, 2).map((c) => c.textContent));
  expect(rows.sort()).toEqual([
    ["Average HRV in sleep", "38 ms"],
    ["Deep sleep", "1 hr 31 min"],
    ["HRV (RMSSD)", "41.1 ms"],
  ]);
});
