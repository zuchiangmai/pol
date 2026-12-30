// @vitest-environment happy-dom
import { cell } from "@pol/app-kit";
import { applyLanguages, fmt } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import { roomNightData } from "../src/client/chat/chat-room.ts";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import { Home } from "../src/client/home.tsx";
import type { RoomReport } from "../src/client/lib/health/db/room-report.ts";
import type { RoomNight } from "../src/client/lib/health/score/room/report.ts";
import type { Night } from "../src/client/lib/health/score/sleep/night.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import { markLeft } from "../src/client/room/door.tsx";
import { comfortOf, RoomChart, zoneOf } from "../src/client/room/room-chart.tsx";
import { useStayList } from "../src/client/room/room-data.ts";
import type { RoomStay } from "../src/client/room/room-flow.ts";
import { nightsOf, RoomHistory } from "../src/client/room/room-history.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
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
  deps.calm.set();
  deps.fd.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.bike.catchUp = async () => ({ taken: 0, following: false, failed: false });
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
    useCanteen: hookOf({ status: null, busy: false, fail: null }),
  } satisfies Partial<Live> as Live;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const show = async (at: string) => {
    await act(async () =>
      root.render(
        <LiveCtx.Provider value={live}>
          <HealthApp sub={at} deps={deps} live={live} take={() => {}} />
        </LiveCtx.Provider>,
      ),
    );
    await flush();
  };
  await show(sub);
  return { box, deps, went, toasts, show };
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
  inBed: {},
  settle: null,
  finished: false,
  voided: false,
  movedTo: null,
  erased: false,
  ...o,
});

function fakeRoom(d: Deps, stays: RoomStay[], moved: RoomStay[] = []) {
  const calls: string[] = [];
  d.room = {
    due: async () => true,
    place: async () => ({ ok: true, place: { name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] } }),
    moves: async () => moved.filter((s) => !s.endShown).map((s) => ({ ...s })),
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
    missed: () => false,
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
      const s = stays.find((x) => x.stay === stay) ?? moved.find((x) => x.stay === stay);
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
const leaveDialog = () => {
  const box = document.querySelector("[role=alertdialog]");
  if (!box) throw new Error("the leave dialog is not open");
  return box;
};
const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

const folds = (root: ParentNode) => [...root.querySelectorAll<HTMLDetailsElement>("details.h-unfold")];
const unfold = async (root: ParentNode, title: string) => {
  const fold = folds(root).find((d) => d.querySelector(".h-unfold-t")?.firstChild?.textContent === title);
  if (!fold) throw new Error(`no fold called ${title}: ${folds(root).map((d) => d.querySelector(".h-unfold-t")?.textContent)}`);
  await act(async () => {
    fold.open = true;
    fold.dispatchEvent(new Event("toggle"));
  });
  await flush(0);
};
const lead = (root: ParentNode) => root.querySelector(".h-sky h2")?.textContent;

test("scanning a room's code shows what the room records and checks in, then shows the stay", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  let calls: string[] = [];
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    calls = fakeRoom(d, stays);
  });
  expect([...box.querySelectorAll(".h-unfold .h-need b")].map((b) => b.textContent)).toEqual([
    "The sensors record around the clock",
    "Eight Sleep",
    "One person at a time",
    "Also on your Dashboard and Sleep page",
    "Your stay doesn’t end by itself",
  ]);
  expect(box.textContent).not.toContain("Sensor data from rooms isn’t encrypted");
  expect(button(box, "Check In")?.closest(".h-room-page > .h-room-dock")).toBeTruthy();
  await click(button(box, "Check In"));
  expect(calls.filter((c) => c !== "sync")).toEqual(["in e1-east", "pull AAAAAAAAAAAAAAAAAAAAAQ"]);
  expect(button(box, "Leave Room")).toBeTruthy();
  expect(box.textContent).toContain("The first data since you checked in hasn’t arrived yet.");
  expect(box.querySelector(".h-air")).toBeNull();
});

test("right after check-in the arrival card shows its flowers once, then both go for good", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  const setup = (d: Deps) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    fakeRoom(d, stays);
  };
  const { box } = await open("s/e1-east", setup);
  await click(button(box, "Check In"));
  const card = box.querySelector(".h-arrive");
  expect(card?.previousElementSibling?.className).toBe("h-stay-msg");
  expect(card?.nextElementSibling?.className).toContain("h-live");
  expect(card?.textContent).toBe("You’re here. Sit for a while. There’s no rush.");
  const flower = card?.querySelector("img");
  expect(flower?.getAttribute("src")).toContain("flowers.svg");
  await act(async () => void flower?.dispatchEvent(new Event("load")));
  await flush(2300);
  expect(box.querySelector(".h-bloom")?.hasAttribute("data-out")).toBe(false);
  await flush(100);
  expect(box.querySelector(".h-bloom")?.getAttribute("data-out")).toBe("fade");
  await flush(4000);
  expect(box.querySelector(".h-arrive")?.hasAttribute("data-out")).toBe(true);
  await flush(1600);
  expect(box.querySelector(".h-arrive")).toBeNull();
  const again = await open("s/e1-east", setup);
  expect(button(again.box, "Leave Room")).toBeTruthy();
  expect(again.box.querySelector(".h-arrive")).toBeNull();
});

test("right after check-in the room's current air readings are on the page, with no chart yet", async () => {
  vi.setSystemTime(NOW + 20_000);
  const stays: RoomStay[] = [];
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    fakeRoom(d, stays);
    const rpc = d.db.rpc;
    const latest = async () => stays.map((s) => ({ side: null, code: "x:room_temperature", value: 22.5, at: s.from }));
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomLatest" ? latest : Reflect.get(o, k)) }) };
  });
  await click(button(box, "Check In"));
  expect(box.querySelector(".h-air")?.textContent).toContain("22.5");
  expect(box.querySelector(".h-trend")).toBeNull();
  expect(box.textContent).not.toContain("Loading…");
  expect(box.textContent).not.toContain("aren’t sending data");
});

test("a stay whose data couldn't be fetched says so instead of blaming the sensors", async () => {
  vi.setSystemTime(NOW);
  let calls: string[] = [];
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    calls = fakeRoom(d, [stayOf({ from: NOW - 1000, pulled: null, winTo: null })]);
    d.room.missed = () => true;
  });
  expect(box.textContent).toContain("Couldn’t load this room’s data. Check your connection and try again.");
  calls.length = 0;
  await click(button(box, "Try Again"));
  expect(calls).toContain("pull AAAAAAAAAAAAAAAAAAAAAQ");
  expect(box.textContent).not.toContain("aren’t sending data");
});

test("a room someone else is checked in to says so, without saying who or until when", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    fakeRoom(d, []);
    d.room.checkIn = async () => ({ ok: false, code: "busy", status: 409 });
  });
  expect(box.textContent).toContain("One person at a time");
  await click(button(box, "Check In"));
  expect(box.textContent).toContain("Someone is already checked in to E1 East. If this is your room, ask the staff to free it.");
  expect(button(box, "Check In")).toBeTruthy();
});

test("checking in elsewhere says the current stay ends", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf({ room: "e2-west", name: "E2 West" })];
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    fakeRoom(d, stays);
  });
  expect(box.textContent).toContain("You’re checked in to E2 West. Checking in to E1 East ends that stay.");
  expect(button(box, "Move to E1 East")).toBeTruthy();
});

test("the dashboard shows the stay right after the stations, with the room's latest readings, and says when the sensors stopped", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => {
    fakeRoom(d, [stayOf()]);
  });
  const card = box.querySelector(".h-hero");
  expect(card?.querySelector("h2")?.textContent).toBe("Sleep Room");
  expect(card?.textContent).toContain("E1 East");
  expect(card?.textContent).toContain("Comfortable");
  expect(card?.textContent).toContain("22.5 °C");
  expect(card?.textContent).toContain("48%");
  expect(card?.textContent).not.toContain("31");
  expect(box.querySelector(".h-board-top")?.firstElementChild).toBe(card);
  const stations = box.querySelector(".h-ci-go");
  expect(stations && card && stations.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  const late = await open("", (d) => {
    fakeRoom(d, [stayOf({ winTo: NOW - 3 * 3_600_000 })]);
  });
  expect(late.box.querySelector(".h-hero-w")?.textContent).toContain("Room sensors haven’t uploaded since");
  expect(late.box.querySelector(".h-hero-r")?.textContent).toMatch(/^Room, 3 hr\. ago|^Room, 3 hours ago/);
  expect(late.box.querySelector(".h-hero-r .h-hero-v")).toBeNull();
  expect(late.box.querySelector(".h-hero-r")?.textContent).toContain("22.5 °C");
});

test("the Sleep Room has the first card whether staying or not, and other sleep comes after it", () => {
  const props = { view: "ready", rows: [], fresh: 0, dropped: 0, go: () => {} };
  const board = [{ key: "sleep", node: <p>Sleep card</p>, row: <p>Sleep row</p>, full: true }];
  const roomPast = <p>Past card</p>;
  const home = (o: object) => renderToStaticMarkup(<Home {...({ ...props, ...o } as unknown as ComponentProps<typeof Home>)} />);
  const top = (html: string) => /<div class="h-board-top">(.*?)<\/div>/.exec(html)?.[1];
  const staying = home({ board, roomLive: <p>Room</p> });
  expect(top(staying)).toBe("<p>Room</p>");
  expect(staying).toContain("<li><p>Sleep row</p></li>");
  expect(staying).not.toContain("Sleep card");
  const away = home({ board, roomPast });
  expect(top(away)).toBe("<p>Past card</p>");
  expect(away.indexOf("Past card")).toBeLessThan(away.indexOf("Sleep card"));
  expect(top(home({ roomPast }))).toBe("<p>Past card</p>");
  expect(top(home({ board }))).toContain("Spend a night in a Sleep Room");
  expect(home({ board })).toContain("Sleep card");
  const fresh = home({ counts: null });
  expect(fresh).toContain("Spend a night in a Sleep Room");
  expect(fresh.indexOf("Spend a night")).toBeLessThan(fresh.indexOf("Start Recording"));
  const waiting = home({ settled: false });
  expect(waiting).toContain("Decrypting your data");
  expect(waiting).not.toContain("h-ci-l");
});

test("the stay card waits until the health data has been read, like every other card", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => {
    fakeRoom(d, [stayOf()]);
    const rpc = d.db.rpc;
    const never = () => new Promise<never>(() => {});
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "latest" ? never : Reflect.get(o, k)) }) };
  });
  expect(box.querySelector(".h-hero")).toBeNull();
  expect(box.querySelector(".h-board-two")).toBeNull();
});

test("leaving asks first, then checks out and says so", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf({ from: NOW - 6 * 3_600_000 })];
  let calls: string[] = [];
  const { box, toasts, went } = await open("sleep-room/stay", (d) => {
    calls = fakeRoom(d, stays);
    const rpc = d.db.rpc;
    const kept = async () => [
      { stay: "AAAAAAAAAAAAAAAAAAAAAQ", room: "e1-east", name: "E1 East", from: NOW - 6 * 3_600_000, to: NOW, tz_min: 420, bed: false },
    ];
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomStays" ? kept : Reflect.get(o, k)) }) };
  });
  await click(button(document.body, "Leave Room"));
  expect(document.body.textContent).toContain("Leave E1 East?");
  await click(button(leaveDialog(), "Leave Room"));
  expect(calls.filter((c) => c.startsWith("out"))).toEqual(["out AAAAAAAAAAAAAAAAAAAAAQ"]);
  expect(toasts).not.toContain("Left E1 East");
  expect(went.at(-1)).toBe("health/sleep-room/history/AAAAAAAAAAAAAAAAAAAAAQ");
  expect(button(box, "Leave Room")).toBeUndefined();
  expect(box.textContent).toContain("Your stay in E1 East has ended");
});

test("leaving a stay that kept no data goes to the dashboard, not to a page that can't find it", async () => {
  vi.setSystemTime(NOW);
  const { box, went, toasts } = await open("sleep-room/stay", (d) => void fakeRoom(d, [stayOf({ from: NOW - 6 * 3_600_000 })]));
  await click(button(box, "Leave Room"));
  await click(button(leaveDialog(), "Leave Room"));
  expect(went.at(-1)).toBe("health");
  expect(toasts).toContain("Left E1 East");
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

test("a stay staff moved to another room is told once, saying the wrong room's data was removed", async () => {
  vi.setSystemTime(NOW);
  const moved = [stayOf({ to: NOW - 3_600_000, reason: "moved", voided: true, erased: true, finished: true, movedTo: "E2 West" })];
  let calls: string[] = [];
  const { box } = await open("", (d) => {
    calls = fakeRoom(d, [], moved);
  });
  expect(box.textContent).toContain("Staff moved your stay from E1 East to E2 West. The readings from E1 East were removed from this app.");
  const banner = [...box.querySelectorAll(".h-banner")].find((b) => b.textContent?.includes("Staff moved"));
  await click(banner?.querySelector("button"));
  expect(calls).toContain("ack end");
  expect(box.textContent).not.toContain("Staff moved your stay");
});

test("a stay that ended shows on the room's own page too, above checking in again", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    fakeRoom(d, [stayOf({ to: NOW - 60_000, reason: "left" })]);
  });
  expect(box.querySelector(".h-banner")?.textContent).toContain("You left E1 East");
  expect(button(box, "Check In")).toBeTruthy();
});

test("a bed side can be put first from the stay details, and the More page leads back to the stay", async () => {
  vi.setSystemTime(NOW);
  const set: unknown[] = [];
  const { box } = await open("sleep-room/stay", (d) => {
    fakeRoom(d, [stayOf()]);
    const rpc = d.db.rpc;
    const fake: Record<string, unknown> = { setRoomFirst: async (a: unknown) => void set.push(a), roomFirst: async () => [] };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
    d.sync = { ...d.sync, stamp: async () => ({ set_at: "1", set_by: "dev-a" }) };
  });
  await unfold(box, "Room data");
  const sides = box.querySelectorAll(".h-bed");
  expect(sides).toHaveLength(2);
  expect(sides[0]?.textContent).toContain("Left side");
  expect(sides[1]?.textContent).toContain("No reading from the sensor");
  await click(button(sides[1] ?? document.body, "Set as Priority"));
  expect(set).toMatchObject([{ room: "e1-east", side: "right", first: true }]);

  const more = await open("more", (d) => {
    fakeRoom(d, [stayOf()]);
  });
  const row = [...more.box.querySelectorAll("button")].find((b) => b.textContent?.includes("Checked in · E1 East"));
  await click(row);
  expect(more.went).toContain("health/sleep-room/stay");
});

test("the home card shows a stay that arrives after the page opened, once the room data changes", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  const rooms = cell<number>(0);
  const { box } = await open("", (d) => void fakeRoom(d, stays), rooms);
  expect(box.querySelector(".h-hero")?.textContent).not.toContain("E1 East");
  stays.push(stayOf());
  await act(async () => rooms.set(1));
  await flush(300);
  expect(box.querySelector(".h-hero")?.textContent).toContain("E1 East");
});

test("comfort words follow one table, and an unknown code has none", () => {
  expect(comfortOf("x:room_temperature", 17)).toEqual({ tone: "fair", text: "Cool" });
  expect(comfortOf("x:room_temperature", 22)).toEqual({ tone: "ok", text: "Comfortable" });
  expect(comfortOf("x:room_humidity", 70)).toEqual({ tone: "fair", text: "Humid" });
  expect(comfortOf("x:room_co2", 900)).toEqual({ tone: "fair", text: "Fair" });
  expect(comfortOf("x:room_co2", 1500)).toEqual({ tone: "poor", text: "Poor" });
  expect(comfortOf("x:room_pm25", 8)).toEqual({ tone: "ok", text: "Good" });
  expect(comfortOf("x:bed_temperature", 30)).toBeNull();
});

test("the stay page draws the picked sensor's trend over the last day or the whole stay", async () => {
  vi.setSystemTime(NOW);
  const asked: { from: number; to: number; size: number }[] = [];
  const stay = stayOf({ from: NOW - 3 * 86_400_000 });
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    fakeRoom(d, [stay]);
    const rpc = d.db.rpc;
    const series = async (a: { from: number; to: number; size: number }) => {
      asked.push(a);
      const buckets = [0, 1, 2, 3].map((i) => ({ at: a.from + i * a.size, avg: 20 + i, min: 19 + i, max: 21 + i, ms: a.size }));
      return [
        { room: "e1-east", name: "E1 East", side: null, code: "x:room_temperature", unit: "Cel", tz_min: 420, buckets },
        { room: "e1-east", name: "E1 East", side: null, code: "x:room_humidity", unit: "%", tz_min: 420, buckets },
      ];
    };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomSeries" ? series : Reflect.get(o, k)) }) };
  });
  await unfold(box, "Room data");
  const trend = box.querySelector(".h-trend");
  expect(trend?.querySelector("h3")?.textContent).toBe("Room temperature");
  expect(trend?.textContent).toContain("Mean21.5 °C");
  expect(trend?.textContent).toContain("Lowest19 °C");
  expect(trend?.querySelector("figure .h-rc-line")).toBeTruthy();
  expect(asked.at(-1)?.to).toBe(NOW - (NOW % 60_000));
  expect(asked.some((a) => a.to - a.from === 86_400_000)).toBe(true);
  await click(button(trend ?? box, "This stay"));
  expect(asked.at(-1)?.from).toBe(stay.from);
  await click([...box.querySelectorAll<HTMLButtonElement>(".h-pick button")].find((b) => b.textContent === "Room humidity"));
  expect(box.querySelector(".h-trend h3")?.textContent).toBe("Room humidity");
  expect(box.textContent).not.toMatch(/until|ends/i);
});

test("a room with one mattress shows its bed temperature once, with no sides to put first", async () => {
  vi.setSystemTime(NOW);
  const single = (d: Deps) => {
    fakeRoom(d, [stayOf({ sides: [] })]);
    d.room = { ...d.room, place: async () => ({ ok: true, place: { name: "E1 East", tz: "Asia/Bangkok", sides: [] } }) };
    const latest = async () => [
      { side: null, code: "x:room_temperature", value: 22.5, at: NOW - 600_000 },
      { side: null, code: "x:bed_temperature", value: 31.5, at: NOW - 600_000 },
    ];
    const rpc = d.db.rpc;
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomLatest" ? latest : Reflect.get(o, k)) }) };
  };
  const home = await open("", single);
  expect(home.box.querySelector(".h-hero")?.textContent).toContain("22.5 °C");
  expect(home.box.textContent).not.toContain("each side of the bed");

  const page = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    single(d);
  });
  await unfold(page.box, "Room data");
  const beds = page.box.querySelectorAll(".h-bed");
  expect(beds).toHaveLength(1);
  expect(beds[0]?.textContent).toContain("31.5");
  expect(page.box.textContent).not.toContain("Left side");
  expect(button(page.box, "Set as Priority")).toBeUndefined();
});

const withReadings =
  (readings: { side: null; code: string; value: number | null; at: number }[], series: unknown[] = [], hours = 10, nights: Night[] = []) =>
  (d: Deps) => {
    fakeRoom(d, [stayOf({ sides: [], from: NOW - hours * 3_600_000 })]);
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    const rpc = d.db.rpc;
    const latest = async () => readings;
    const drawn = async () => series;
    const slept = async () => (nights.length ? [{ side: null, nights, daily: [] }] : []);
    const fake: Record<string, unknown> = { roomLatest: latest, roomSeries: drawn, roomNights: slept };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
  };

const sleptUntil = (end: number): Night => ({
  day: new Date(end + 7 * 3_600_000).toISOString().slice(0, 10),
  sourceId: 1,
  kind: "total",
  start: end - 7 * 3_600_000,
  end,
  tz: 420,
  asleepMs: null,
  bedMs: 7 * 3_600_000,
  naps: [],
  napMs: 0,
  efficiency: null,
  stages: null,
});

test("whole-night results that came in after a nap aren't shown as the latest night", async () => {
  vi.setSystemTime(NOW);
  const r = (code: string, value: number) => ({ side: null, code, value, at: NOW - 600_000 });
  const page = await open("s/e1-east", withReadings([r("x:bed_occupied", 1), r("x:bed_sleep_quality_score", 91)]));
  await unfold(page.box, "Room data");
  const text = page.box.querySelector(".h-matt")?.textContent ?? "";
  expect(text).toContain("Bed presenceIn bed");
  expect(text).not.toContain("Latest night");
  expect(text).not.toContain("91");
});

test("a connected mattress shows who-is-in-bed, its settings, time in bed and the latest night", async () => {
  vi.setSystemTime(NOW);
  const at = NOW - 600_000;
  const r = (code: string, value: number | null) => ({ side: null, code, value, at });
  const page = await open(
    "s/e1-east",
    withReadings(
      [
        r("x:room_temperature", 22.5),
        r("x:bed_occupied", 1),
        r("loinc:8867-4", 58),
        r("x:bed_target_temperature", 24),
        r("x:bed_level", -20),
        r("x:bed_mode", 2),
        r("x:bed_sleep_quality_score", 88),
        r("x:bed_time_slept", 27_000),
      ],
      [
        {
          room: "e1-east",
          name: "E1 East",
          side: null,
          code: "x:bed_occupied",
          unit: "{state}",
          tz_min: 420,
          buckets: [{ at: NOW - 9 * 3_600_000, avg: 1, min: 1, max: 1, ms: 8 * 3_600_000, imp: "" }],
        },
      ],
      10,
      [sleptUntil(NOW - 3_600_000)],
    ),
  );
  await unfold(page.box, "Room data");
  const text = page.box.querySelector(".h-matt")?.textContent ?? "";
  expect(text).toContain("Eight Sleep can take up to 30 minutes to notice a change.");
  for (const s of [
    "Bed presenceIn bed",
    "Heart rate58",
    "24 °C",
    "-20%",
    "Smart schedule",
    "Eight Sleep results",
    "Sleep quality score88Updated",
    "Time slept7 hr 30 min",
  ])
    expect(text).toContain(s);
  expect(text).toContain("Time in bed, last 24 hours8 hr");
  expect(text).not.toContain("Bed temperature");
  expect(page.box.textContent).not.toContain("No Eight Sleep data");
});

test("a night with a disconnect says the time in bed may be short, and a score missing from the latest night isn't last night's", async () => {
  vi.setSystemTime(NOW);
  const H = 3_600_000;
  const r = (code: string, value: number, ago: number) => ({ side: null, code, value, at: NOW - ago * H });
  const page = await open(
    "s/e1-east",
    withReadings(
      [r("x:bed_occupied", 0, 1), r("x:bed_sleep_quality_score", 88, 1), r("x:bed_sleep_routine_score", 71, 25)],
      [
        {
          room: "e1-east",
          name: "E1 East",
          side: null,
          code: "x:bed_occupied",
          unit: "{state}",
          tz_min: 420,
          buckets: [{ at: NOW - 9 * H, avg: 1, min: 1, max: 1, ms: 3 * H, imp: "" }],
          gaps: [[NOW - 6 * H, NOW - H]],
        },
      ],
      48,
      [sleptUntil(NOW - 26 * H), sleptUntil(NOW - 2 * H)],
    ),
  );
  await unfold(page.box, "Room data");
  const text = page.box.querySelector(".h-matt")?.textContent ?? "";
  expect(text).toContain("3 hr 0 minMay be too short: Eight Sleep disconnected for part of this time.");
  expect(text).toContain("Sleep quality score88Updated");
  expect(text).toContain("No new resultEight Sleep doesn’t send a score again when it’s the same as the night before.");
  expect(text).not.toContain("71");
});

test("a mattress reading newer than this device's clock still shows", async () => {
  vi.setSystemTime(NOW);
  const page = await open("s/e1-east", withReadings([{ side: null, code: "loinc:8867-4", value: 58, at: NOW + 90_000 }]));
  await unfold(page.box, "Room data");
  expect(page.box.querySelector(".h-matt")?.textContent).toContain("Heart rate58");
});

test("a room without mattress readings says so, and an older stay's mattress readings aren't shown as this one's", async () => {
  vi.setSystemTime(NOW);
  const page = await open(
    "s/e1-east",
    withReadings([
      { side: null, code: "x:room_temperature", value: 22.5, at: NOW - 600_000 },
      { side: null, code: "x:bed_sleep_quality_score", value: 88, at: NOW - 48 * 3_600_000 },
    ]),
  );
  await unfold(page.box, "Room data");
  expect(page.box.querySelector(".h-matt")).toBeNull();
  expect(page.box.textContent).toContain("No Eight Sleep data yet. Turn on the Eight Sleep in your room, and its data will show up here.");
});

test("the assistant offers to look at the Sleep Room only to someone who has stayed in one", async () => {
  vi.setSystemTime(NOW);
  const ask = "How was the Sleep Room over my last few nights?";
  const withAi = (d: Deps, stays: RoomStay[]) => {
    fakeRoom(d, stays);
    d.ai.usable = async () => ({ key: "k", model: "m" });
  };
  const stayed = await open("chat", (d) => withAi(d, [stayOf()]));
  await flush(100);
  expect(button(stayed.box, ask)).toBeTruthy();
  const never = await open("chat", (d) => withAi(d, []));
  await flush(100);
  expect(button(never.box, ask)).toBeUndefined();
});

test("room charts tell time in the room's own zone, whatever zone the device is in", async () => {
  expect(zoneOf(420)).toBe("+07:00");
  expect(zoneOf(-570)).toBe("-09:30");
  expect(zoneOf(undefined)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const from = Date.UTC(2026, 0, 1, 0);
  const to = from + 12 * 3_600_000;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <RoomChart
        name="Room temperature"
        code="x:room_temperature"
        buckets={[{ at: from, avg: 24, min: 23, max: 25, ms: 3_600_000, imp: "i" }]}
        from={from}
        to={to}
        size={3_600_000}
        zone={zoneOf(420)}
      />,
    ),
  );
  const ticks = [...host.querySelectorAll(".h-rc-x span")].map((e) => e.textContent);
  expect(ticks).toEqual([from, from + 6 * 3_600_000, to].map((ms) => fmt.clock(ms, "+07:00")));
  expect(fmt.clock(from, "+07:00")).not.toBe(fmt.clock(from, "-05:00"));
  await act(async () => root.unmount());
  host.remove();
});

const PAST = [
  {
    stay: "AAAAAAAAAAAAAAAAAAAAAg",
    room: "e2-west",
    name: "E2 West",
    from: NOW - 4 * 86_400_000,
    to: NOW - 2 * 86_400_000,
    tz_min: 420,
    bed: true,
  },
  {
    stay: "AAAAAAAAAAAAAAAAAAAAAw",
    room: "e1-east",
    name: "E1 East",
    from: NOW - 20 * 86_400_000,
    to: NOW - 19 * 86_400_000,
    tz_min: 420,
    bed: false,
  },
  {
    stay: "AAAAAAAAAAAAAAAAAAAABA",
    room: "e3-west",
    name: "E3 West",
    from: NOW - 30 * 86_400_000,
    to: NOW - 30 * 86_400_000 + 4 * 3_600_000,
    tz_min: 420,
    bed: false,
  },
];

function fakePast(d: Deps, asked: { room?: string; from: number; to: number; size: number }[] = [], past = PAST) {
  const rpc = d.db.rpc;
  const fake: Record<string, unknown> = {
    roomStays: async () => past.map((s) => ({ ...s })),
    roomSeries: async (a: { room?: string; from: number; to: number; size: number }) => {
      asked.push(a);
      const buckets = [0, 1].map((i) => ({ at: a.from + i * a.size, avg: 22 + i, min: 21 + i, max: 23 + i, ms: a.size }));
      return [
        { room: a.room, name: "", side: null, code: "x:room_temperature", unit: "Cel", tz_min: 420, buckets },
        { room: a.room, name: "", side: "left", code: "x:bed_temperature", unit: "Cel", tz_min: 420, buckets },
      ];
    },
  };
  d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
}

test("the home card passes over a brief visit for the latest stay with a night", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => {
    fakeRoom(d, []);
    fakePast(d, [], [{ ...PAST[2], from: NOW - 4_000_000, to: NOW - 2_000_000 } as (typeof PAST)[number], ...PAST]);
  });
  expect(box.querySelector(".h-hero")?.textContent).toContain("E2 West");
});

test("after checking out, the home screen shows the last stay in a card that opens that stay", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("", (d) => {
    fakeRoom(d, []);
    fakePast(d);
  });
  const card = box.querySelector(".h-hero");
  expect(card?.textContent).toContain("E2 West");
  expect(card?.textContent).toContain("Latest overnight stay");
  expect(card?.textContent).not.toContain("Checked in");
  expect(card?.textContent).toContain("2 nights");
  expect(card?.textContent).toContain("Averages for this stay");
  expect(card?.textContent).toContain("22.5 °C");
  expect(card?.querySelectorAll("button")).toHaveLength(1);
  await click(card?.querySelector("button"));
  expect(went.at(-1)).toBe("health/sleep-room/history/AAAAAAAAAAAAAAAAAAAAAg");
});

test("Back from a past stay goes to the list only when the list opened it, and home otherwise", async () => {
  vi.setSystemTime(NOW);
  const stay = "sleep-room/history/AAAAAAAAAAAAAAAAAAAAAg";
  const { box, went, show } = await open("", (d) => {
    fakeRoom(d, []);
    fakePast(d);
  });
  await show(stay);
  await click(box.querySelector(".h-top .h-back"));
  expect(went.at(-1)).toBe("health");
  await click(button(box, "Stay History"));
  expect(went.at(-1)).toBe("health/sleep-room/history");
  await show("sleep-room/history");
  await show(stay);
  await click(box.querySelector(".h-top .h-back"));
  expect(went.at(-1)).toBe("health/sleep-room/history");
  await show("");
  await show(stay);
  await click(box.querySelector(".h-top .h-back"));
  expect(went.at(-1)).toBe("health");
});

test("a past stay opened by its address goes back home", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("sleep-room/history/AAAAAAAAAAAAAAAAAAAAAg", (d) => {
    fakeRoom(d, []);
    fakePast(d);
  });
  await click(box.querySelector(".h-top .h-back"));
  expect(went.at(-1)).toBe("health");
});

test("the stay history lists every past stay it is given, newest first, and opens one", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("sleep-room/history", (d) => {
    fakeRoom(d, []);
    fakePast(d);
  });
  expect(box.querySelector("h1")?.textContent).toBe("Stay History");
  const rows = [...box.querySelectorAll(".h-hist-list .h-report")];
  expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["E2 West", "E1 East", "E3 West"]);
  expect(box.textContent).not.toContain("Checked in");
  await click(rows[1]);
  expect(went.at(-1)).toBe("health/sleep-room/history/AAAAAAAAAAAAAAAAAAAAAw");
});

test("a past stay shows its averages and charts over the whole stay, with nothing to change", async () => {
  vi.setSystemTime(NOW);
  const asked: { from: number; to: number; size: number }[] = [];
  const { box } = await open("sleep-room/history/AAAAAAAAAAAAAAAAAAAAAg", (d) => {
    fakeRoom(d, []);
    fakePast(d, asked);
  });
  expect(box.querySelector("h1")?.textContent).toBe("E2 West");
  await unfold(box, "Room data");
  expect(box.textContent).toContain("Averages for this stay");
  expect(box.querySelector(".h-trend h3")?.textContent).toBe("Room temperature");
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((a) => a.from === PAST[0]?.from)).toBe(true);
  expect(box.querySelector(".h-trend")?.textContent).toContain("Mean22.5 °C");
  expect(box.textContent).toContain("Stay average");
  expect(button(box, "This stay")).toBeUndefined();
  expect(button(box, "Set as Priority")).toBeUndefined();
  expect(button(box, "Leave Room")).toBeUndefined();
});

test("nights count the evenings slept, with an arrival after midnight counting for the night before", () => {
  const H = 3_600_000;
  const at = (d: number, h: number) => Date.UTC(2026, 11, d, h) - 7 * H;
  const of = (from: number, to: number) => nightsOf({ ...(PAST[0] as (typeof PAST)[number]), from, to });
  expect(of(at(3, 15), at(5, 11))).toBe(2);
  expect(of(at(3, 23), at(4, 10))).toBe(1);
  expect(of(at(4, 1), at(4, 9))).toBe(1);
  expect(of(at(3, 19), at(5, 19))).toBe(2);
});

test("the stay in progress isn't shown as a past stay, even by its address", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/history/AAAAAAAAAAAAAAAAAAAAAQ", (d) => {
    fakeRoom(d, [stayOf()]);
    const rpc = d.db.rpc;
    const all = async () => [{ ...(PAST[0] as (typeof PAST)[number]), stay: "AAAAAAAAAAAAAAAAAAAAAQ", from: NOW - 6 * 3_600_000, to: NOW }];
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomStays" ? all : Reflect.get(o, k)) }) };
  });
  expect(box.textContent).toContain("Can’t find this stay");
});

test("a stay from an earlier year shows its year, and this year's stays don't", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/history", (d) => {
    fakeRoom(d, []);
    fakePast(d);
    const rpc = d.db.rpc;
    const old = Date.UTC(2025, 2, 10, 14);
    const all = async () => [
      ...PAST.slice(0, 1).map((x) => ({ ...x })),
      { ...(PAST[1] as (typeof PAST)[number]), from: old, to: old + 20 * 3_600_000 },
    ];
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomStays" ? all : Reflect.get(o, k)) }) };
  });
  const lines = [...box.querySelectorAll(".h-hist-list .h-report-t small")].map((x) => x.textContent ?? "");
  expect(lines[0]).not.toContain("2026");
  expect(lines[1]).toContain("2025");
});

test("while checked in, Back from the stay history returns to the stay", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("sleep-room/history", (d) => {
    fakeRoom(d, [stayOf()]);
    fakePast(d);
  });
  await click(box.querySelector(".h-top button"));
  expect(went.at(-1)).toBe("health/sleep-room/stay");
});

test("an unknown stay says it can't be found", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("sleep-room/history/AAAAAAAAAAAAAAAAAAAAAA", (d) => {
    fakeRoom(d, []);
    fakePast(d);
  });
  expect(box.textContent).toContain("Can’t find this stay");
  await click(button(box, "Stay History"));
  expect(went.at(-1)).toBe("health/sleep-room/history");
});

test("a past stay with no room data still has its card, without averages", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => {
    fakeRoom(d, []);
    fakePast(d);
    const rpc = d.db.rpc;
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomSeries" ? async () => [] : Reflect.get(o, k)) }) };
  });
  const card = box.querySelector(".h-hero");
  expect(card?.textContent).toContain("E2 West");
  expect(card?.textContent).not.toContain("Averages for this stay");
});

test("while checked in, the stay page leads to earlier stays", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: ["left", "right"] });
    fakeRoom(d, [stayOf()]);
    fakePast(d);
  });
  await click(box.querySelector('.h-top-r [aria-label="Stay History"]'));
  expect(went.at(-1)).toBe("health/sleep-room/history");
});

test("while checked in for the first time, there is no Stay History button", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", (d) => {
    fakeRoom(d, [stayOf()]);
  });
  expect(box.querySelector("h1")?.textContent).toBe("E1 East");
  expect(box.querySelector('[aria-label="Stay History"]')).toBeNull();
});

const MIN = 60_000;
const bedNight = (day: string, up: number) => {
  const end = Date.parse(`${day}T00:00:00Z`) + up * MIN;
  const start = end - 8 * 60 * MIN;
  return {
    day,
    sourceId: 1,
    kind: "staged" as const,
    start,
    end,
    tz: 420,
    asleepMs: 7 * 60 * MIN,
    bedMs: 8 * 60 * MIN,
    stages: { awake: 60 * MIN, core: 240 * MIN, deep: 90 * MIN, rem: 90 * MIN, unspecified: 0 },
    efficiency: 87.5,
    naps: [],
    napMs: 0,
  };
};
const bedOf = (side: "left" | "right" | null) => ({
  side,
  nights: [bedNight("2026-12-05", 0), bedNight("2026-12-06", 20), bedNight("2026-12-07", -15)],
  daily: ["2026-12-05", "2026-12-06", "2026-12-07"].flatMap((day, i) => [
    { code: "loinc:8867-4", day, value: 58 + i },
    { code: "x:daily_sleep_avg_hrv", day, value: 44 - i },
    { code: "x:daily_sleep_respiratory_rate", day, value: 14 + i / 2 },
    { code: "x:bed_sleep_quality_score", day, value: 80 + i },
  ]),
});
const withNights =
  (sides: ("left" | "right" | null)[], first: string[] = []) =>
  (d: Deps) => {
    withReadings([{ side: null, code: "loinc:8867-4", value: 58, at: NOW - 600_000 }], [], 90)(d);
    const rpc = d.db.rpc;
    const fake: Record<string, unknown> = { roomNights: async () => sides.map(bedOf), roomFirst: async () => first };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
  };

test("the stay page charts the Eight Sleep nights like the sleep page does", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("s/e1-east", withNights([null]));
  await unfold(box, "Room data");
  const bed = box.querySelector(".h-bedsleep");
  expect([...(bed?.querySelectorAll("h4") ?? [])].map((h) => h.textContent)).toEqual([
    "Sleep",
    "Duration",
    "Timing",
    "Stages",
    "Night physiology",
    "Eight Sleep scores",
  ]);
  expect(bed?.textContent).toContain("3 nights with data");
  expect(bed?.textContent).toContain("Average heart rate during sleep");
  expect(bed?.textContent).toContain("59 bpm");
  expect(bed?.querySelectorAll(".h-sl-spark .h-sl-bar")).toHaveLength(3);
  expect(bed?.querySelectorAll(".h-slp-trend")).toHaveLength(4);
  expect(box.textContent).not.toContain("Someone slept on each side");
  expect(box.textContent).not.toMatch(/mattress/i);
});

const H = 60 * MIN;
const BED_FROM = Date.UTC(2026, 11, 6, 16);
const SERIES: Record<string, number> = {
  "x:room_co2": 1250,
  "x:room_temperature": 23,
  "x:room_humidity": 50,
  "x:room_pm25": 6,
  "loinc:8867-4": 56,
};
const roomNight = (o: Partial<RoomNight> = {}): RoomNight => {
  const window = { start: BED_FROM, end: BED_FROM + 8 * H, tz: 420 };
  const air = {
    code: "x:room_co2",
    avg: 1250,
    min: 700,
    max: 1600,
    ms: 8 * H,
    enough: true,
    share: 0.3,
    over: 0.7,
    under: 0,
    worst: { from: BED_FROM + 2 * H, to: BED_FROM + 7 * H, way: "over" as const, awake: null },
  };
  return {
    day: "2026-12-07",
    kind: "night",
    brief: false,
    window,
    basis: "bed",
    source: "E1 East",
    early: false,
    cut: false,
    sleep: { ...bedNight("2026-12-07", 0), kind: "staged", start: window.start, end: window.end },
    bedAsleepMs: null,
    stages: [
      { start: window.start, end: window.start + 3 * H, stage: "light" },
      { start: window.start + 3 * H, end: window.end, stage: "deep" },
    ],
    wakes: 2,
    awake: 0.1,
    air: [air],
    vitals: [
      { key: "hr", value: 63, usual: 55, nights: 10, delta: 8, off: "up", worse: true, run: 1 },
      { key: "hrv", value: 30, usual: null, nights: 4, delta: null, off: null, worse: false, run: 0 },
    ],
    findings: [
      { id: "air:x:room_co2", code: "x:room_co2", way: "over", avg: 1250, from: BED_FROM + 2 * H, to: BED_FROM + 7 * H, awake: null },
      { id: "restless", efficiency: 78 },
    ],
    ...o,
  };
};
const clockNight = (day = "2026-12-07"): RoomNight =>
  roomNight({
    day,
    basis: "clock",
    source: null,
    sleep: null,
    stages: [],
    wakes: null,
    awake: null,
    vitals: [],
    findings: [{ id: "calm" }],
  });

const breathing = (value: number) =>
  ({ key: "breath", value, usual: null, nights: 1, delta: null, off: null, worse: false, run: 0 }) as const;

const withReport =
  (
    report: Partial<RoomReport>,
    o: { stay?: Partial<RoomStay>; first?: string[]; readings?: unknown[]; set?: unknown[]; asked?: unknown[] } = {},
  ) =>
  (d: Deps) => {
    const calls = fakeRoom(d, [stayOf({ from: NOW - 30 * H, ...o.stay })]);
    const rpc = d.db.rpc;
    const fake: Record<string, unknown> = {
      roomReport: async (a: unknown) => {
        o.asked?.push(a);
        return { nights: [], more: false, side: null, unsure: false, ...report };
      },
      roomSeries: async (a: { room: string; from: number; to: number; size: number }) =>
        Object.entries(SERIES).map(([code, v]) => ({
          room: a.room,
          name: a.room,
          side: null,
          code,
          unit: "",
          tz_min: 420,
          buckets: Array.from({ length: Math.ceil((a.to - a.from) / a.size) }, (_, i) => ({
            at: a.from + i * a.size,
            avg: v + (i % 5),
            min: v,
            max: v + 5,
            ms: a.size,
            imp: "",
          })),
        })),
      roomFirst: async () => o.first ?? [],
      setRoomFirst: async (a: unknown) => void o.set?.push(a),
      ...(o.readings ? { roomLatest: async () => o.readings } : {}),
    };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (x, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(x, k)) }) };
    d.sync = { ...d.sync, stamp: async () => ({ set_at: "1", set_by: "dev-a" }) };
    return calls;
  };
const air = (code: string, value: number) => ({ side: null, code, value, at: NOW - 600_000 });

test("a bed slept in on both sides asks which side is the guest's, and takes the answer", async () => {
  vi.setSystemTime(NOW);
  const set: unknown[] = [];
  const both = await open("sleep-room/stay", withReport({ nights: [clockNight()], unsure: true }, { set }));
  expect(both.box.textContent).toContain("Which side is yours?");
  await click(button(both.box, "Left side"));
  expect(set).toMatchObject([{ room: "e1-east", side: "left", first: true }]);
  const chosen = await open("sleep-room/stay", withReport({ nights: [clockNight()], unsure: false }, { first: ["left"] }));
  expect(chosen.box.textContent).not.toContain("Which side is yours?");
});

test("the stay page says how the room is now and how the night went", async () => {
  vi.setSystemTime(NOW);
  const asked: unknown[] = [];
  const { box } = await open("sleep-room/stay", withReport({ nights: [roomNight()] }, { asked, stay: { winTo: NOW - 300_000 } }));
  expect(asked[0]).toMatchObject({ room: "e1-east", tz: "Asia/Bangkok", ended: false, heard: NOW - 300_000 });
  const live = box.querySelector(".h-live");
  expect(live?.querySelector("h2")?.textContent).toBe("The room is comfortable");
  expect(live?.textContent).toContain("Right now");
  await unfold(box, "The whole night");
  const night = box.querySelector(".h-nr");
  expect(night?.textContent).toContain("11:00 PM – 7:00 AM");
  expect(night?.textContent).toContain("Asleep for 78% of the time in bed");
  expect(night?.textContent).toContain("CO₂ was high much of the time");
  expect(night?.textContent).toContain("Longest stretch: 1:00 AM – 6:00 AM. Average: 1,250 ppm.");
  expect(night?.textContent).toContain("Usually 55 bpm");
  expect(night?.textContent).toContain("8 bpm higher");
  expect(night?.textContent).toContain("Compared after 3 more nights");
  expect(night?.textContent).toContain("Measured from whoever slept in this bed");
});

test("the timeline reads out one moment across every row, by keyboard and for screen readers", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", withReport({ nights: [roomNight()] }));
  await unfold(box, "The whole night");
  const slider = box.querySelector<HTMLElement>('.h-nt [role="slider"]');
  expect(slider?.getAttribute("aria-valuetext")).toBe("Averages");
  const press = async (key: string, shiftKey = false) => {
    await act(async () => void slider?.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true })));
  };
  await press("Home");
  expect(slider?.getAttribute("aria-valuetext")).toMatch(/^11:00 PM, Light, Heart rate 56 bpm/);
  await press("ArrowRight", true);
  await press("ArrowRight");
  expect(slider?.getAttribute("aria-valuetext")).toMatch(/^11:35 PM, /);
  await press("End");
  expect(slider?.getAttribute("aria-valuetext")).toMatch(/^6:59 AM, Deep/);
  await press("Escape");
  expect(slider?.getAttribute("aria-valuetext")).toBe("Averages");
  expect(box.querySelectorAll(".h-nt table tbody tr")).toHaveLength(5);
});

test("a night with air data only is called the room overnight, and says how to get more", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", withReport({ nights: [clockNight()] }));
  const night = box.querySelector(".h-nr");
  expect(night?.textContent).toContain("The room overnight");
  expect(night?.textContent).toContain("Turn on the Eight Sleep to see your sleep here too.");
  expect(night?.textContent).not.toContain("Heart and breathing");
  expect(night?.textContent).not.toContain("Efficiency");
});

const soFar = (o: Partial<RoomNight> = {}): RoomNight =>
  clockWith({ kind: "stay", window: { start: NOW - 2 * H, end: NOW, tz: 420 }, findings: [], ...o });
const clockWith = (o: Partial<RoomNight>): RoomNight => ({ ...clockNight(), ...o });

test("from check-in the page reports on the stay so far, and says when the first night report comes", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", withReport({ nights: [soFar()] }, { stay: { from: NOW - 2 * H } }));
  expect(box.querySelector(".h-sky")).toBeNull();
  await unfold(box, "Since you checked in");
  expect(lead(box)).toBe("Since you checked in");
  expect(box.querySelector(".h-nr")?.textContent).toContain("The room in this time");
  expect(box.querySelector(".h-nr")?.textContent).not.toMatch(/night|22:00/i);
  expect(box.textContent).toContain("Your first night report comes in the morning");
});

test("a nap is called a nap, isn't compared with nights, and leaves the first night still to come", async () => {
  vi.setSystemTime(NOW);
  const nap = roomNight({
    kind: "nap",
    brief: true,
    vitals: [{ key: "hr", value: 58, usual: null, nights: 0, delta: null, off: null, worse: false, run: 0 }],
    findings: [],
  });
  const { box } = await open("sleep-room/stay", withReport({ nights: [nap] }));
  await unfold(box, "Nap");
  expect(lead(box)).toBe("Nap");
  expect(box.querySelector(".h-nr")?.textContent).not.toContain("Compared after");
  expect(box.textContent).toContain("Your first night report comes in the morning");
  const home = await open("", withReport({ nights: [roomNight(), { ...nap, day: "2026-12-08" }] }));
  expect(home.box.querySelector(".h-hero-n")?.textContent).toContain("2 things to note");
  const only = await open("", withReport({ nights: [nap] }));
  expect(only.box.querySelector(".h-hero-n")?.textContent).toBe("Your first sleep report comes in the morning");
});

test("a long stay without a night says its report covers the last 24 hours", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(
    "sleep-room/stay",
    withReport({ nights: [soFar({ window: { start: NOW - 24 * H, end: NOW, tz: 420 } })] }, { stay: { from: NOW - 32 * H } }),
  );
  await unfold(box, "Last 24 hours");
  expect(lead(box)).toBe("Last 24 hours");
});

test("someone who checks in in the morning sees the readings, not folded away", async () => {
  const am = Date.UTC(2026, 11, 6, 23);
  vi.setSystemTime(am);
  const { box } = await open(
    "sleep-room/stay",
    withReport({ nights: [soFar({ window: { start: am - H, end: am, tz: 420 } })] }, { stay: { from: am - H, winTo: am } }),
  );
  expect(box.querySelector(".h-live")).toBeTruthy();
  expect(box.querySelector(".h-live")?.hasAttribute("data-fold")).toBe(false);
});

test("a stay of minutes is kept in the history with how long it was, and opens", async () => {
  vi.setSystemTime(NOW);
  const id = "AAAAAAAAAAAAAAAAAAAAAw";
  const set = (d: Deps) => {
    fakeRoom(d, []);
    const rpc = d.db.rpc;
    const fake: Record<string, unknown> = {
      roomStays: async () => [
        { stay: id, room: "e1-east", name: "E1 East", from: NOW - 5 * H, to: NOW - 5 * H + 20 * MIN, tz_min: 420, bed: false },
      ],
      roomReport: async () => ({
        nights: [soFar({ window: { start: NOW - 5 * H, end: NOW - 5 * H + 20 * MIN, tz: 420 } })],
        more: false,
        side: null,
        unsure: false,
      }),
    };
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (x, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(x, k)) }) };
  };
  const list = await open("sleep-room/history", set);
  expect(list.box.querySelector(".h-hist-list")?.textContent).toContain("20 min");
  expect(list.box.querySelector(".h-hist-list")?.textContent).not.toContain("night");
  const page = await open(`sleep-room/history/${id}`, set);
  expect(page.box.textContent).toMatch(/20 ?minTime in the room/);
  expect(page.box.textContent).not.toMatch(/Nights/);
  expect(page.box.querySelector(".h-nr h2")?.textContent).toBe("This stay");
});

test("what goes to the assistant says when it is a nap or the stay so far", () => {
  const stay = roomNightData(soFar(), "E1 East");
  expect(stay).toContain('kind="stay"');
  expect(stay).not.toContain("22:00-07:00");
  expect(
    roomNightData(
      roomNight({
        kind: "nap",
        brief: true,
        vitals: [{ key: "hr", value: 58, usual: null, nights: 0, delta: null, off: null, worse: false, run: 0 }],
      }),
      "E1 East",
    ),
  ).toContain("not compared with earlier nights");
});

test("picking another night shows that night", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", withReport({ nights: [clockNight("2026-12-06"), roomNight()] }));
  expect(lead(box)).toBe("Mon, Dec 7, asleep for");
  expect(box.querySelectorAll(".h-nr-row button")).toHaveLength(2);
  await click(box.querySelector('[data-day="2026-12-06"]'));
  expect(box.querySelector(".h-sky")?.textContent).toContain("No sleep record for this night");
  expect(box.querySelector(".h-sky")?.textContent).toContain("Sun, Dec 6");
  expect(box.querySelector(".h-nr")?.textContent).toContain("The room stayed comfortable");
});

test("old readings aren't passed off as how the room is now", async () => {
  vi.setSystemTime(NOW);
  const some = await open("sleep-room/stay", withReport({}, { stay: { winTo: NOW - H } }));
  expect(some.box.querySelector(".h-live")?.textContent).toContain("As of 6:00 PM");
  const old = await open("sleep-room/stay", withReport({}, { stay: { winTo: NOW - 3 * H } }));
  expect(old.box.querySelector(".h-live h2")).toBeNull();
  expect(old.box.textContent).toContain("Room sensors haven’t uploaded since");
});

test("with fine dust in the air it never suggests opening a window, even when CO₂ is high too", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", withReport({}, { readings: [air("x:room_pm25", 60), air("x:room_co2", 1500)] }));
  const live = box.querySelector(".h-live");
  expect(live?.querySelector("h2")?.textContent).toBe("There is fine dust in the air");
  expect(live?.textContent).toContain("Keep the windows closed.");
  expect(live?.textContent).not.toMatch(/open a window/i);
});

test("while the page is open it asks for new data every minute, slower after failures, and not when hidden", async () => {
  vi.setSystemTime(NOW);
  let calls: string[] = [];
  let seen = true;
  let ok = true;
  const { deps } = await open("sleep-room/stay", (d) => {
    calls = withReport({ nights: [roomNight()] })(d);
    const pull = d.room.pull;
    d.room.pull = async (s) => (ok ? pull(s) : (calls.push(`pull ${s}`), { ok: false, code: "network" }));
    d.visible = () => seen;
  });
  expect(deps.visible()).toBe(true);
  const pulls = () => calls.filter((c) => c.startsWith("pull")).length;
  const start = pulls();
  await flush(66_000);
  expect(pulls()).toBe(start + 1);
  ok = false;
  await flush(66_000);
  expect(pulls()).toBe(start + 2);
  await flush(66_000);
  expect(pulls()).toBe(start + 2);
  await flush(66_000);
  expect(pulls()).toBe(start + 3);
  ok = true;
  seen = false;
  await flush(20 * MIN);
  expect(pulls()).toBe(start + 3);
});

test("the stay page opens from what this device has, without asking the server what the room is", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("s/e1-east", (d) => {
    withReport({ nights: [roomNight()] })(d);
    d.deviceKind = () => new Promise(() => {});
  });
  expect(box.querySelector(".h-nr")).toBeTruthy();
});

test("in the morning the readings fold away under the report, and a tap brings them back", async () => {
  const am = Date.UTC(2026, 11, 7, 1);
  vi.setSystemTime(am);
  const { box } = await open("sleep-room/stay", withReport({ nights: [roomNight()] }, { stay: { winTo: am - MIN } }));
  expect(box.querySelector(".h-live")?.hasAttribute("data-fold")).toBe(true);
  await click(button(box, "Show the readings"));
  expect(box.querySelector(".h-live")?.hasAttribute("data-fold")).toBe(false);
});

test("a stay that ends while the page is open says so", async () => {
  vi.setSystemTime(NOW);
  const stays = [stayOf({ from: NOW - 30 * H })];
  const { box } = await open("sleep-room/stay", (d) => {
    withReport({ nights: [roomNight()] })(d);
    d.room = { ...d.room, stays: async () => stays.map((s) => ({ ...s })) };
  });
  stays[0] = stayOf({ from: NOW - 30 * H, to: NOW - MIN, reason: "left" });
  await click(box.querySelector('[aria-label="Update Now"]'));
  expect(box.textContent).toContain("Your stay in E1 East has ended");
  expect(box.querySelector(".h-live")).toBeNull();
});

test("a sensor that stopped long ago has no say in how the room is now", async () => {
  vi.setSystemTime(NOW);
  const old = { ...air("x:room_pm25", 90), at: NOW - 10 * H };
  const { box } = await open("sleep-room/stay", withReport({}, { readings: [old, air("x:room_co2", 600)] }));
  expect(box.querySelector(".h-live h2")?.textContent).toBe("The room is comfortable");
  expect(box.querySelector(".h-live")?.textContent).not.toContain("90");
});

test("handing a night to the assistant sends that night only, and says it may not be the person's", async () => {
  vi.setSystemTime(NOW);
  const { box, deps, went } = await open("sleep-room/stay", withReport({ nights: [clockNight("2026-12-06"), roomNight()] }));
  await click(button(box, "Ask the Health Assistant about this"));
  expect(went.at(-1)).toBe("health/chat/new");
  const text = deps.draft.take()?.data?.text ?? "";
  expect(text).toContain('day="2026-12-07"');
  expect(text).not.toContain("2026-12-06");
  expect(text).toContain("may not be the user");
  expect(text).toContain("Room CO2 | avg 1250 ppm");
});

test("the home card sums up the room and the latest night, and opens the stay page", async () => {
  vi.setSystemTime(NOW);
  const { box, went } = await open("", withReport({ nights: [roomNight()] }));
  const card = box.querySelector(".h-hero");
  expect(card?.querySelector(".h-hero-r")?.textContent).toMatch(/^Room nowComfortable/);
  expect(card?.querySelector(".h-hero-n")?.textContent).toContain("2 things to note");
  const shown = roomNight().stages;
  const times = [...(card?.querySelectorAll(".h-hero-g li") ?? [])];
  expect(times.map((li) => li.getAttribute("data-stage")).sort()).toEqual([...new Set(shown.map((x) => x.stage))].sort());
  for (const li of times) expect(li.textContent).toMatch(/\d.*(hr|min)$/);
  expect(card?.querySelectorAll(".h-sky-s > span").length).toBeGreaterThan(0);
  expect(card?.querySelectorAll("button")).toHaveLength(1);
  await click(card?.querySelector(".h-sl-open"));
  expect(went.at(-1)).toBe("health/sleep-room/stay");
});

test("no page says room data isn't encrypted", async () => {
  vi.setSystemTime(NOW);
  for (const sub of ["sleep-room", "privacy"]) {
    const { box } = await open(sub, (d) => void fakeRoom(d, []));
    expect(box.textContent).not.toMatch(/Sensor data from rooms/);
  }
});

test("a bed-only night explains a dropped connection, and otherwise why its efficiency can read low", async () => {
  vi.setSystemTime(NOW);
  const base = roomNight();
  const bedOnly = { ...base, stages: [], sleep: base.sleep ? { ...base.sleep, kind: "bed" as const, stages: null, efficiency: 80 } : null };
  const low = await open("sleep-room/stay", withReport({ nights: [bedOnly] }));
  await unfold(low.box, "The whole night");
  expect(low.box.textContent).toContain("Eight Sleep notices you leaving bed 10–30 minutes late, so efficiency can read a little low.");
  const cut = { ...bedOnly, cut: true, sleep: bedOnly.sleep ? { ...bedOnly.sleep, efficiency: null } : null };
  const dropped = await open("sleep-room/stay", withReport({ nights: [cut] }));
  await unfold(dropped.box, "The whole night");
  expect(dropped.box.textContent).toContain("Eight Sleep lost its connection for part of this night.");
  expect(dropped.box.textContent).not.toContain("efficiency can read a little low");
});

const greet = (box: HTMLElement) => box.querySelector(".h-greet");
const MORNING = BED_FROM + 9 * H;
const morningStay = (report: Partial<RoomReport>, o: { stay?: Partial<RoomStay>; first?: string[] } = {}) =>
  open("sleep-room/stay", withReport(report, { ...o, stay: { from: MORNING - 30 * H, winTo: MORNING - 60_000, ...o.stay } }));

test("a calm morning opens with the night, how long it was, and its breathing rhythm to play", async () => {
  vi.setSystemTime(MORNING);
  const calm = await morningStay({ nights: [roomNight({ findings: [{ id: "calm" }], vitals: [breathing(14.2)] })] });
  expect(lead(calm.box)).toBe("Good morning. Last night you slept");
  expect(calm.box.querySelector(".h-sky")?.textContent).toContain("Notice how your body feels today.");
  expect(greet(calm.box)).toBeNull();
  await unfold(calm.box, "Breathing rhythm");
  expect(calm.box.querySelector(".h-rhythm")?.textContent).toContain(
    "About 14 breaths a minute through this night. The flower keeps that rhythm.",
  );
  await click(button(calm.box, "Stop"));
  expect(button(calm.box, "Play the breathing pace")).toBeTruthy();
});

test("a morning with unusual body data asks to look below, never to notice how the body feels", async () => {
  vi.setSystemTime(MORNING);
  const { box } = await morningStay({
    nights: [roomNight({ findings: [{ id: "vitals", items: [{ key: "hr", way: "up", delta: 8 }], run: 1, early: false }] })],
  });
  const sky = box.querySelector(".h-sky")?.textContent;
  expect(sky).toContain("Some of your body data was different from your usual. Please look below first.");
  expect(sky).not.toContain("Notice how your body feels");
});

test("the night on one line says every stage and the time out of range in words", async () => {
  vi.setSystemTime(MORNING);
  const { box } = await morningStay({ nights: [roomNight()] });
  const sky = box.querySelector(".h-sky");
  expect(sky?.textContent).toContain("CO₂ high, 1:00 AM – 6:00 AM");
  expect(sky?.textContent).toContain("Longest time out of range");
  for (const li of sky?.querySelectorAll(".h-sky-k li:not([data-stage=air])") ?? []) expect(li.textContent).toMatch(/(hr|min)$/);
  expect(sky?.querySelectorAll(".h-sky-s > span").length).toBeGreaterThan(0);
});

test("a morning without a sleep record, without a report, or with two sleepers says which it is", async () => {
  vi.setSystemTime(MORNING);
  const quiet = await morningStay({ nights: [clockNight()] });
  expect(lead(quiet.box)).toBe("No sleep record for this night");
  expect(folds(quiet.box).some((d) => d.textContent?.startsWith("Breathing rhythm"))).toBe(false);
  const wait = await morningStay({ nights: [] });
  expect(greet(wait.box)?.textContent).toContain("Last night’s report isn’t here yet.");
  const side = await morningStay({ nights: [clockNight()], unsure: true });
  const ask = side.box.querySelector(".h-nr-side");
  expect(ask?.nextElementSibling?.className).toBe("h-nr");
  expect(lead(side.box)).toBe("Mon, Dec 7");
});

test("a room that needs attention now comes before the night", async () => {
  vi.setSystemTime(MORNING);
  const at = MORNING - 60_000;
  const stuffy = await open(
    "sleep-room/stay",
    withReport(
      { nights: [clockNight()] },
      { stay: { from: MORNING - 30 * H, winTo: at }, readings: [{ side: null, code: "x:room_co2", value: 2400, at }] },
    ),
  );
  const live = stuffy.box.querySelector(".h-live");
  expect(live?.getAttribute("data-tone")).not.toBe("ok");
  expect(live?.nextElementSibling?.className).toBe("h-nr");
  const fine = await morningStay({ nights: [clockNight()] });
  expect(fine.box.querySelector(".h-nr")?.nextElementSibling?.className).toContain("h-live");
});

test("slow breathing opens over the page, ends on its own, and stops when the page is hidden", async () => {
  const NIGHT = Date.UTC(2026, 11, 7, 15);
  vi.setSystemTime(NIGHT);
  const release = vi.fn(async () => {});
  Object.defineProperty(navigator, "wakeLock", { value: { request: async () => ({ release }) }, configurable: true });
  const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(""));
  const audio = vi.fn();
  vi.stubGlobal("AudioContext", audio);
  const { box } = await open(
    "sleep-room/stay",
    withReport({ nights: [clockNight()] }, { stay: { from: NIGHT - 5 * H, winTo: NIGHT - 60_000 } }),
  );
  expect(greet(box)?.textContent).toContain("That’s enough for today.");
  await click(button(box, "Start"));
  const dialog = () => box.querySelector("dialog");
  expect(dialog()?.open).toBe(true);
  expect(dialog()?.textContent).toContain("Breathe gently, just as you always do.");
  expect(dialog()?.querySelector(".h-breath-m")?.textContent).toBe("In");
  await flush(2_500);
  expect(dialog()?.querySelector(".h-breath-m")?.textContent).toBe("Out");
  await flush(19_000);
  expect(dialog()?.querySelector(".h-breath-m")?.textContent).toBe("");
  await flush(40_000);
  expect(dialog()?.textContent).toContain("You can put the phone down now. Good night.");
  expect(release).toHaveBeenCalled();
  expect(fetched.mock.calls.map(([url]) => /bell-(long|short)/.exec(String(url))?.[1])).toEqual(["long", "short"]);
  expect(audio).not.toHaveBeenCalled();
  await click(button(box, "Back"));
  expect(dialog()).toBeNull();
  await click(button(box, "Start"));
  const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(dialog()).toBeNull();
  seen.mockRestore();
  fetched.mockRestore();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "wakeLock");
});

test("a stay just left says goodbye once, warmly, however many nights it was", async () => {
  vi.setSystemTime(NOW);
  const stay = PAST[0] as (typeof PAST)[number];
  const at = `sleep-room/history/${stay.stay}`;
  const report = { nights: [roomNight({ day: "2026-12-04" }), clockNight("2026-12-05")], more: false, side: null, unsure: false };
  const setup = (d: Deps) => {
    fakeRoom(d, []);
    fakePast(d);
    const rpc = d.db.rpc;
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomReport" ? async () => report : Reflect.get(o, k)) }) };
  };
  markLeft(stay.stay);
  const { box, show } = await open(at, setup);
  const text = greet(box)?.textContent;
  expect(text).toContain("We spent 2 nights together.");
  expect(text).toContain("1 night has something to note.");
  expect(text).toContain("I’ll be here, looking forward to seeing you again.");
  expect(greet(box)?.querySelectorAll(".h-bouquet .h-fl")).toHaveLength(2);
  expect(greet(box)?.querySelector("canvas, svg, li")).toBeNull();
  expect(box.querySelector(".h-top")?.textContent).toContain("2 nights");
  await show("");
  await show(at);
  expect(greet(box)).toBeNull();
});

const rpcWith = (d: Deps, fake: Record<string, unknown>) => {
  const rpc = d.db.rpc;
  d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (typeof k === "string" && k in fake ? fake[k] : Reflect.get(o, k)) }) };
};
const broken = async () => {
  throw new Error("read failed");
};

test("the dashboard card leaves out a sensor that stopped long ago, like the stay page", async () => {
  vi.setSystemTime(NOW);
  const old = { ...air("x:room_co2", 1834), at: NOW - 10 * H };
  const { box } = await open("", withReport({}, { readings: [old, air("x:room_temperature", 22)] }));
  const card = box.querySelector(".h-hero")?.textContent;
  expect(card).toContain("22 °C");
  expect(card).not.toContain("1,834");
});

test("a stay never updated since check-in counts the days from check-in", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("", (d) => void fakeRoom(d, [stayOf({ from: NOW - 21 * 24 * H, pulled: null, winTo: null })]));
  expect(box.querySelector(".h-hero-w")?.textContent).toContain("Not updated for 21 days.");
});

test("stay times are told in the room's zone, not the device's", async () => {
  vi.setSystemTime(NOW);
  const at = Date.UTC(2026, 11, 7, 1, 5);
  const { box } = await open("sleep-room/stay", (d) => {
    fakeRoom(d, [stayOf({ from: at, winTo: at + H, gap: [at, at + 2 * H] })]);
  });
  expect(box.querySelector(".h-stay-s")?.textContent).toContain("8:05");
  const banners = [...box.querySelectorAll(".h-banner")].map((b) => b.textContent).join(" ");
  expect(banners).toContain("9:05");
  expect(banners).toContain("10:05");
  expect(banners).not.toContain("1:05 AM");
});

test("a report that can't be read again keeps the night already shown, and says so", async () => {
  vi.setSystemTime(NOW);
  let fail = false;
  const { box } = await open("sleep-room/stay", (d) => {
    withReport({ nights: [roomNight()] })(d);
    const { roomReport } = d.db.rpc;
    rpcWith(d, { roomReport: (a: Parameters<typeof roomReport>[0]) => (fail ? broken() : roomReport(a)) });
  });
  expect(box.querySelector(".h-nr")).toBeTruthy();
  expect(box.textContent).not.toContain("Can’t read the data.");
  fail = true;
  await flush(31 * 60_000);
  expect(box.querySelector(".h-nr")).toBeTruthy();
  expect(box.textContent).toContain("Can’t read the data.");
});

test("a past stay whose averages can't be read says so instead of having no data", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`sleep-room/history/${PAST[0]?.stay}`, (d) => {
    fakeRoom(d, []);
    fakePast(d);
    rpcWith(d, { roomSeries: broken });
  });
  expect(box.textContent).toContain("Can’t read the data.");
  expect(box.textContent).not.toContain("No data in this period yet.");
});

function StayList({ deps }: { deps: Deps }) {
  const past = useStayList(deps, true, "");
  return (
    <RoomHistory deps={deps} stays={past.stays} current={null} back={() => {}} go={() => {}} retry={past.failed ? past.retry : undefined} />
  );
}

test("a list of stays that can't be read offers to try again, and never claims there are none", async () => {
  let fail = true;
  const { deps } = await open("licenses", (d) => rpcWith(d, { roomStays: async () => (fail ? broken() : []) }));
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(<StayList deps={deps} />));
  expect(box.textContent).toContain("Can’t read the data.");
  expect(box.textContent).not.toContain("No past stays on this device");
  fail = false;
  await click(button(box, "Try Again"));
  expect(box.textContent).toContain("No past stays on this device");
});

test("asking about a past stay becomes possible once the connection is back", async () => {
  vi.setSystemTime(NOW);
  let online = false;
  const tell = new Set<() => void>();
  const { box } = await open(`sleep-room/history/${PAST[0]?.stay}`, (d) => {
    withReport({ nights: [roomNight()] })(d);
    fakeRoom(d, []);
    fakePast(d);
    d.online = () => online;
    d.onOnline = (fn) => {
      tell.add(fn);
      return () => void tell.delete(fn);
    };
  });
  expect(button(box, "Ask the Health Assistant about this stay")?.disabled).toBe(true);
  online = true;
  await act(async () => {
    for (const fn of tell) fn();
  });
  expect(button(box, "Ask the Health Assistant about this stay")?.disabled).toBe(false);
});

test("a check-out that fails says why, and only blames the connection when it was that", async () => {
  vi.setSystemTime(NOW);
  const say = async (leave: Deps["room"]["leave"]) => {
    const { box } = await open("sleep-room/stay", (d) => {
      fakeRoom(d, [stayOf()]);
      d.room.leave = leave;
    });
    await click(button(box, "Leave Room"));
    await click(button(leaveDialog(), "Leave Room"));
    const text = box.querySelector(".h-stay-msg")?.textContent;
    document.body.replaceChildren();
    return text;
  };
  expect(await say(async () => ({ ok: false, code: "network" }))).toBe("Couldn’t check out. Connect to the internet and try again.");
  expect(await say(async () => ({ ok: false, code: "none" }))).toBe("Can’t find this stay");
  expect(await say(broken)).toBe("Something went wrong. Try again.");
});

test("a nap after the night doesn't take the night's place on the stay page", async () => {
  vi.setSystemTime(MORNING);
  const night = roomNight();
  const at = night.window.end + 10 * 60_000;
  const nap = { ...clockNight("2026-12-08"), kind: "nap" as const, window: { start: at, end: at + 20 * 60_000, tz: 420 } };
  const { box } = await morningStay({ nights: [night, nap] });
  expect(lead(box)).toBe("Good morning. Last night you slept");
});

test("by the evening a night more than twelve hours old is named by its date", async () => {
  vi.setSystemTime(BED_FROM + 8 * H + 12.5 * H);
  const { box } = await morningStay({ nights: [roomNight()] });
  expect(lead(box) ?? "").not.toContain("Last night");
  expect(box.textContent).toContain("Dec 7");
});

test("a long past stay lists every night with its length, draws seven flowers at most, and names a night without sleep", async () => {
  vi.setSystemTime(NOW);
  const stay = PAST[0] as (typeof PAST)[number];
  const days = ["2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
  const nights = [...days.map((day) => roomNight({ day })), clockNight("2026-12-05")];
  const page = (unsure: boolean) => (d: Deps) => {
    fakeRoom(d, []);
    fakePast(d);
    rpcWith(d, {
      roomStays: async () => [{ ...stay, from: stay.to - 7 * 86_400_000 }],
      roomReport: async () => ({ nights, more: false, side: null, unsure }),
    });
  };
  const at = `sleep-room/history/${stay.stay}`;
  markLeft(stay.stay);
  const { box } = await open(at, page(false));
  expect(greet(box)?.querySelectorAll(".h-bouquet .h-fl")).toHaveLength(7);
  expect(greet(box)?.querySelector(".h-bouquet small")?.textContent).toBe("and 1 more night");
  const rows = folds(box.querySelector('[aria-label="Each night"]') ?? box).map((d) => d.querySelector("summary")?.textContent);
  expect(rows).toHaveLength(8);
  expect(rows[0]).toContain("No sleep record");
  expect(rows[1]).toMatch(/\d hr/);
  for (const fold of folds(box.querySelector('[aria-label="Each night"]') ?? box).slice(0, 2)) {
    await act(async () => {
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
    });
  }
  await flush(0);
  expect(box.querySelectorAll(".h-nr")).toHaveLength(2);
  const asks = [...box.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("Ask the Health Assistant"));
  expect(asks.map((b) => b.textContent)).toEqual(["Ask the Health Assistant about this stay"]);
  const two = await open(at, page(true));
  expect(two.box.textContent).not.toContain("No sleep record");
});

test("room data still being read is never reported as sensors sending nothing", async () => {
  vi.setSystemTime(NOW);
  let answer = () => {};
  const { box } = await open("sleep-room/stay", (d) => {
    fakeRoom(d, [stayOf({ from: NOW - 30 * H })]);
    rpcWith(d, {
      roomLatest: async () => {
        await new Promise<void>((ok) => {
          answer = ok;
        });
        return [];
      },
    });
  });
  expect(box.textContent).not.toContain("aren’t sending data");
  await act(async () => answer());
  await flush(0);
  expect(box.textContent).toContain("aren’t sending data");
});

test("while the first download after check-in runs, the page says loading and never that it failed", async () => {
  vi.setSystemTime(NOW);
  const stays: RoomStay[] = [];
  let arrive = () => {};
  const { box } = await open("s/e1-east", (d) => {
    d.deviceKind = async () => ({ ok: true, kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] });
    fakeRoom(d, stays);
    d.room.checkIn = async (room) => {
      const s = stayOf({ room, from: Date.now(), pulled: null, winTo: null });
      stays.push(s);
      return { ok: true, stay: s, again: false };
    };
    d.room.pull = async () => {
      await new Promise<void>((ok) => {
        arrive = ok;
      });
      for (const s of stays) Object.assign(s, { pulled: Date.now(), winTo: Date.now() });
      return { ok: true, written: 0, finished: false, more: false };
    };
  });
  await click(button(box, "Check In"));
  expect(box.textContent).not.toContain("Couldn’t load");
  expect(box.textContent).not.toContain("aren’t sending data");
  await act(async () => arrive());
  await flush(0);
  expect(box.textContent).toContain("The first data since you checked in hasn’t arrived yet.");
});

test("once a morning is known to have no night yet, a later update keeps that note in place", async () => {
  vi.setSystemTime(MORNING);
  const { box, deps } = await morningStay({ nights: [] });
  expect(greet(box)?.textContent).toContain("Last night’s report isn’t here yet.");
  deps.room.pull = () => new Promise(() => {});
  await click(box.querySelector(".h-stay-up"));
  expect(box.querySelector(".h-stay-up")?.hasAttribute("data-busy")).toBe(true);
  expect(greet(box)?.textContent).toContain("Last night’s report isn’t here yet.");
  expect(box.querySelector(".h-bone-night")).toBeNull();
});

test("a stay not downloaded yet shows loading, not a first-night note or a failure", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open("sleep-room/stay", (d) => {
    fakeRoom(d, [stayOf({ from: NOW - 40 * H, pulled: null, winTo: null })]);
    d.room.sync = () => new Promise(() => {});
    const { rpc } = d.db;
    d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "roomLatest" ? async () => [] : Reflect.get(o, k)) }) };
  });
  expect(box.textContent).toContain("Loading this room’s data…");
  expect(box.textContent).not.toContain("Couldn’t load");
  expect(box.textContent).not.toContain("Your first night report");
  expect(box.querySelector(".h-stay .h-dot-mark")).toBeNull();
});
