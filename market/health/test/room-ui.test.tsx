// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { AppleState } from "../src/client/apple-state.ts";
import type { ChatRun } from "../src/client/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import type { RoomStay } from "../src/client/room-flow.ts";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));
vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

async function open(sub: string, setup: (d: Deps) => void, rooms = cell<number>(0)) {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {},
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
  };
  const went: string[] = [];
  const toasts: string[] = [];
  const deps = createDeps(
    { go: (p) => void went.push(p), toast: (m) => void toasts.push(m) },
    model,
    { scan: cell<ScanAsk | null>(null), apple: cell<AppleState>({ s: "idle" }), chat: cell<ChatRun | null>(null) },
    { base: "https://b.test", aud: "b.test", fetch: async () => new Response("{}") },
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  deps.fd.catchUp = async () => ({ taken: 0, following: false });
  deps.bike.catchUp = async () => ({ taken: 0, following: false });
  deps.whoop.sync = async () => ({ ok: true, written: 0 }) as Awaited<ReturnType<Deps["whoop"]["sync"]>>;
  setup(deps);
  const db = cell<DbStatus>(deps.db.status());
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
    useChat: hookOf(cell<ChatRun | null>(null)),
    useRooms: hookOf(rooms),
  } satisfies Partial<Live> as Live;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await act(async () =>
    root.render(
      <LiveCtx.Provider value={live}>
        <HealthApp sub={sub} deps={deps} live={live} take={() => {}} />
      </LiveCtx.Provider>,
    ),
  );
  await flush();
  return { box, deps, went, toasts };
}

const NOW = Date.UTC(2026, 11, 7, 12);
const stayOf = (o: Partial<RoomStay> = {}): RoomStay => ({
  stay: "AAAAAAAAAAAAAAAAAAAAAQ",
  room: "e1-east",
  name: "E1 East",
  tz: "Asia/Bangkok",
  sides: ["left", "right"],
  from: NOW - 3_600_000,
  until: NOW + 29 * 86_400_000,
  to: null,
  reason: null,
  after: 0,
  doneTo: NOW - 3_600_000,
  reach: NOW - 3_600_000,
  pulled: NOW - 600_000,
  winTo: NOW - 600_000,
  seen: NOW - 60_000,
  gap: null,
  gapShown: false,
  endShown: false,
  pre: {},
  settle: null,
  finished: false,
  ...o,
});

function fakeRoom(d: Deps, stays: RoomStay[]) {
  const calls: string[] = [];
  d.room = {
    place: async () => ({ ok: true, place: { name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] } }),
    checkIn: async (room) => {
      calls.push(`in ${room}`);
      const s = stayOf({ room, from: Date.now() });
      stays.push(s);
      return { ok: true, stay: s, again: false };
    },
    leave: async (stay) => {
      calls.push(`out ${stay}`);
      const s = stays.find((x) => x.stay === stay);
      if (s) Object.assign(s, { to: Date.now(), reason: "left", endShown: true });
      return { ok: true };
    },
    refresh: async () => ({ ok: true, current: null }),
    pull: async (stay) => {
      calls.push(`pull ${stay}`);
      return { ok: true, written: 0, finished: false, more: false };
    },
    sync: async () => {
      calls.push("sync");
      return { ok: true, written: 0 };
    },
    stays: async () => stays.map((s) => ({ ...s })),
    ack: async (stay, what) => {
      calls.push(`ack ${what}`);
      const s = stays.find((x) => x.stay === stay);
      if (s) s[what === "gap" ? "gapShown" : "endShown"] = true;
    },
    forget: async () => {},
    subscribe: () => () => {},
  };
  const latest = async () => [
    { side: null, code: "x:room_temperature", value: 22.5, at: NOW - 600_000 },
    { side: null, code: "x:room_humidity", value: 48, at: NOW - 600_000 },
    { side: "left" as const, code: "x:bed_temperature", value: 31, at: NOW - 600_000 },
    { side: "right" as const, code: "x:bed_temperature", value: null, at: NOW - 600_000 },
  ];
  const rpc = d.db.rpc;
  d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomLatest" ? latest : Reflect.get(o, k)) }) };
  return calls;
}

const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

test("scanning a room's code shows what the room records and checks in, then shows the stay", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  let calls: string[] = [];
  const { box } = await open("s/e1-east", (d) => {
    d.fd.kind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    calls = fakeRoom(d, stays);
  });
  expect(box.textContent).toContain(
    "This room’s sensors record around the clock. While you’re checked in, PhysiMind shows the readings from your stay.",
  );
  expect(box.textContent).toContain("Sensor data from rooms isn’t encrypted for now and is kept on PhysiMind’s servers for 30 days.");
  await click(button(box, "Check In"));
  expect(calls.filter((c) => c !== "sync")).toEqual(["in e1-east", "pull AAAAAAAAAAAAAAAAAAAAAQ"]);
  expect(button(box, "I’ve Left")).toBeTruthy();
  expect(box.textContent).toContain("Left side");
  expect(box.textContent).toContain("No reading from the sensor");
});

test("checking in elsewhere says the current stay ends", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf({ room: "e2-west", name: "E2 West" })];
  const { box } = await open("s/e1-east", (d) => {
    d.fd.kind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    fakeRoom(d, stays);
  });
  expect(box.textContent).toContain("You’re checked in to E2 West. Checking in to E1 East ends that stay.");
  expect(button(box, "Move to E1 East")).toBeTruthy();
});

test("the dashboard shows the stay on top with the room's latest readings, and says when the sensors stopped", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => {
    fakeRoom(d, [stayOf()]);
  });
  const card = box.querySelector(".h-stay-card");
  expect(card?.textContent).toContain("Checked in · E1 East");
  expect(card?.textContent).toContain("22.5 °C");
  expect(card?.textContent).toContain("48%");
  expect(card?.textContent).not.toContain("31");

  const late = await open("", (d) => {
    fakeRoom(d, [stayOf({ winTo: NOW - 3 * 3_600_000 })]);
  });
  expect(late.box.querySelector(".h-stay-card [data-warn]")?.textContent).toContain("Room sensors haven’t uploaded since");
});

test("leaving asks first, then checks out and says so", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf()];
  let calls: string[] = [];
  const { box, toasts } = await open("", (d) => {
    calls = fakeRoom(d, stays);
  });
  await click(box.querySelector(".h-stay-card"));
  await click(button(document.body, "I’ve Left"));
  expect(document.body.textContent).toContain("Leave E1 East?");
  await click(button(document.body, "Leave Room"));
  expect(calls.filter((c) => c.startsWith("out"))).toEqual(["out AAAAAAAAAAAAAAAAAAAAAQ"]);
  expect(toasts).toContain("Left E1 East");
  expect(box.querySelector(".h-stay-card")).toBeNull();
});

test("a stay ended on another device is told once on the dashboard", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf({ to: NOW - 60_000, reason: "left" })];
  let calls: string[] = [];
  const { box } = await open("", (d) => {
    calls = fakeRoom(d, stays);
  });
  expect(box.textContent).toContain("You left E1 East on another device");
  const banner = [...box.querySelectorAll(".h-banner")].find((b) => b.textContent?.includes("E1 East"));
  await click(banner?.querySelector("button"));
  expect(calls).toContain("ack end");
  expect(box.textContent).not.toContain("You left E1 East on another device");
});

test("a bed side can be put first from the stay details, and the More page leads back to the stay", async () => {
  vi.setSystemTime(NOW);
  const set: unknown[] = [];
  const { box } = await open("", (d) => {
    fakeRoom(d, [stayOf()]);
    const rpc = d.db.rpc;
    const fake: Record<string, unknown> = { setRoomFirst: async (a: unknown) => void set.push(a), roomFirst: async () => [] };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
    d.sync = { ...d.sync, stamp: async () => ({ set_at: "1", set_by: "dev-a" }) };
  });
  await click(box.querySelector(".h-stay-card"));
  const sides = document.body.querySelectorAll(".h-stay-sides section");
  expect(sides).toHaveLength(2);
  await click(button(sides[1] ?? document.body, "Set as Priority"));
  expect(set).toMatchObject([{ room: "e1-east", side: "right", first: true }]);

  const more = await open("more", (d) => {
    fakeRoom(d, [stayOf()]);
  });
  const row = [...more.box.querySelectorAll("button")].find((b) => b.textContent?.includes("Checked in · E1 East"));
  await click(row);
  expect(more.went).toContain("health/s/e1-east");
});

test("the home card shows a stay that arrives after the page opened, once the room data changes", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  const rooms = cell<number>(0);
  const { box } = await open("", (d) => void fakeRoom(d, stays), rooms);
  expect(box.textContent).not.toContain("Checked in · E1 East");
  stays.push(stayOf());
  await act(async () => rooms.set(1));
  await flush(300);
  expect(box.textContent).toContain("Checked in · E1 East");
});
