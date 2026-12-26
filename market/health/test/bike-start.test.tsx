// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import { createProfile } from "../src/client/profile.ts";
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

async function open(sub: string, setup: (d: Deps) => void | Promise<void>, rooms = cell<number>(0)) {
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
  deps.fd.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.bike.catchUp = async () => ({ taken: 0, following: false, failed: false });
  deps.whoop.sync = async () => ({ ok: true, written: 0 }) as Awaited<ReturnType<Deps["whoop"]["sync"]>>;
  deps.profile = createProfile({
    scratch: { get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v as string) },
    box: { seal: async (v) => JSON.stringify(v), open: async (v) => JSON.parse(String(v)) },
    changed: async () => void toasts.push("changed"),
  });
  await setup(deps);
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
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => (el as HTMLElement).click());
  await flush();
};
const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

const DEV = "kickr-01";
const WEIGHT = "loinc:29463-7";

function bike(d: Deps, o: { open?: boolean; check?: () => Promise<unknown> } = {}) {
  const started: string[] = [];
  d.fd.kind = async () => ({ ok: true, kind: "bike", name: "KICKR" }) as Awaited<ReturnType<Deps["fd"]["kind"]>>;
  d.bikeLive = (_, on) => {
    on.state({ state: "available", detail: "idle", since: null, open: 0 });
    on.sample({ at: NOW, power: 0, cadence: 0, speed: 0, distance: 0, hr: 70 });
    return () => {};
  };
  const session = { id: "s", state: "open" as const, from: NOW, to: null, reason: null, result: null };
  d.bike = {
    ...d.bike,
    saved: async () => (o.open ? { session: "s", feed: "f" } : null),
    check: async () => {
      await o.check?.();
      return { ok: true, session, taken: 0, bad: 0, unsaved: false } as Awaited<ReturnType<Deps["bike"]["check"]>>;
    },
    follow: (x, w) => {
      void d.bike.check(x).then(w.onResult);
      return () => {};
    },
    start: async (x) => {
      started.push(x);
      return { ok: true, session: "s" };
    },
  };
  return started;
}

const fill = async (el: Element | null | undefined, value: string) => {
  expect(el).toBeTruthy();
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el?.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const settle = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) {
    await new Promise<void>((r) => setImmediate(r));
    await flush(5);
  }
  expect(done()).toBe(true);
};
const asked = (box: HTMLElement) =>
  settle(() => !!box.querySelector("form") || !!box.querySelector(".h-bike-ride") || button(box, "Start Test")?.disabled === false);
const weigh = (d: Deps, value: number, ms: number) =>
  d.db.rpc.enterManual({ entries: [{ metric: WEIGHT, value, unit: "kg", at: { ms, tz_min: 0 } }] });
const submit = async (box: HTMLElement) => {
  await act(async () => box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle(() => !box.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled);
};

test("a rider whose birth month and weight aren't known enters them first, and they are kept for the whole app", async () => {
  vi.setSystemTime(NOW);
  let started: string[] = [];
  const { box, deps, toasts } = await open(`s/${DEV}`, (d) => {
    started = bike(d);
  });
  await asked(box);
  expect(box.querySelector("form h2")?.textContent).toBe("Enter your birth month and weight before you start");
  expect(button(box, "Start Test")).toBeUndefined();
  await submit(box);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Choose your birth year and month.");
  const [year, month] = box.querySelectorAll("form select");
  await fill(year, "1986");
  await fill(month, "5");
  await fill(box.querySelector("form input"), "7");
  await submit(box);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe("Enter a weight from 20 to 300 kg.");
  expect(await deps.profile.get()).toEqual({});
  await fill(box.querySelector("form input"), "72,5");
  await submit(box);
  expect(await deps.profile.get()).toEqual({ birth: "1986-05" });
  expect((await deps.db.rpc.latest()).find((r) => r.code === WEIGHT)?.value).toBe(72.5);
  expect(box.querySelector("form")).toBeNull();
  expect(toasts).not.toContain("changed");
  await click(button(box, "Start Test"));
  expect(started).toEqual([DEV]);
});

test("only what is missing is asked, and an old weight is offered to confirm", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`s/${DEV}`, async (d) => {
    bike(d);
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 120 * 86_400_000);
  });
  await asked(box);
  expect(box.querySelector("form h2")?.textContent).toBe("Check your weight before you start");
  expect(box.querySelectorAll("form select")).toHaveLength(0);
  expect(box.querySelector<HTMLInputElement>("form input")?.value).toBe("80");
  await submit(box);
  expect(button(box, "Start Test")).toBeTruthy();
  expect(box.querySelector(".h-dev-photo")).toBeTruthy();
  await settle(() => !!box.textContent?.includes("There’s no resting heart rate from the last 30 days"));
});

test("someone already known starts straight away, and a ride in progress is never interrupted to ask", async () => {
  vi.setSystemTime(NOW);
  const known = await open(`s/${DEV}`, async (d) => {
    bike(d);
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  });
  await asked(known.box);
  expect(known.box.querySelector("form")).toBeNull();
  expect(button(known.box, "Start Test")).toBeTruthy();
  const riding = await open(`s/${DEV}`, (d) => void bike(d, { open: true }));
  await asked(riding.box);
  expect(riding.box.querySelector("form")).toBeNull();
  expect(button(riding.box, "End Test")).toBeTruthy();
});

test("the form waits until a ride started earlier has been looked up", async () => {
  vi.setSystemTime(NOW);
  let answer = () => {};
  const held = new Promise<void>((r) => {
    answer = r;
  });
  const { box } = await open(`s/${DEV}`, (d) => void bike(d, { open: true, check: () => held }));
  await settle(() => !!button(box, "Start Test"));
  expect(box.querySelector("form")).toBeNull();
  expect(button(box, "Start Test")?.disabled).toBe(true);
  await act(async () => answer());
  await settle(() => !!box.querySelector(".h-bike-ride"));
  expect(box.querySelector("form")).toBeNull();
});

test("a database that fails or never answers doesn't keep a known rider from starting", async () => {
  vi.setSystemTime(NOW);
  const withLatest = (latest: () => Promise<never>) =>
    open(`s/${DEV}`, async (d) => {
      bike(d);
      await d.profile.set({ birth: "1986-05" });
      const rpc = d.db.rpc;
      d.db = { ...d.db, rpc: new Proxy(rpc, { get: (o, k) => (k === "latest" ? latest : Reflect.get(o, k)) }) };
    });
  const failing = await withLatest(() => Promise.reject(new Error("x")));
  await asked(failing.box);
  expect(button(failing.box, "Start Test")?.disabled).toBe(false);
  const silent = await withLatest(() => new Promise<never>(() => {}));
  expect(button(silent.box, "Loading…")?.disabled).toBe(true);
  await flush(8_100);
  expect(button(silent.box, "Start Test")?.disabled).toBe(false);
});

test("while riding, the page keeps the screen on and shows the VO2 max building up", async () => {
  vi.setSystemTime(NOW);
  const request = vi.fn(async () => ({ release: async () => {} }));
  Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
  let push: ((at: number, power: number, hr: number) => void) | undefined;
  const { box } = await open(`s/${DEV}`, async (d) => {
    bike(d, { open: true });
    d.bikeLive = (_, on) => {
      on.state({ state: "in_use", detail: null, since: NOW, open: 1 });
      push = (at, power, hr) => on.sample({ at, power, cadence: 85, speed: 30, distance: 0, hr });
      return () => {};
    };
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 75, NOW - 86_400_000);
  });
  await asked(box);
  await settle(() => !!box.querySelector(".h-vo2"));
  expect(request).toHaveBeenCalledWith("screen");
  expect(box.querySelector(".h-bike-goal")?.textContent).toBe("Ride easy first. 01:00 of warm-up left.");
  expect(box.querySelector(".h-bike-zone")?.textContent).toMatch(/^Target heart rate 1\d\d–1\d\d \/min$/);
  expect(box.querySelector(".h-vo2")?.textContent).toContain(
    "There’s no resting heart rate from the last 30 days, so the result will be less precise.",
  );
  expect(box.querySelector(".h-dev-photo")).toBeNull();
  let beat = 80;
  const ride = async (from: number, to: number) => {
    vi.setSystemTime(NOW + to * 1000);
    await act(async () => {
      for (let s = from; s < to; s++) {
        const watts = s < 60 ? 80 : 140;
        beat += (60 + watts * 0.55 - beat) / 40;
        push?.(NOW + s * 1000, watts, Math.round(beat));
      }
    });
    await flush(5000);
  };
  await ride(0, 150);
  await settle(() => box.querySelector(".h-ride")?.getAttribute("data-scene") === "hold");
  expect(box.querySelector(".h-bike-goal")?.textContent).toMatch(/^Just like this\. Hold it for 01:[23]\d more\.$/);
  expect(box.querySelector(".h-ride-n")?.textContent).toMatch(/^01:[23]\dleft$/);
  expect(box.querySelector(".h-ride-more")?.textContent).toBe("Keep power at 123–157 W");
  await click(button(box, "Stop the pulse"));
  expect(button(box, "Show the pulse")).toBeTruthy();
  expect(box.querySelector(".h-vo2")?.textContent).toContain("Outside the power range, the time moves back. Return to it and keep riding.");
  await ride(150, 6 * 60);
  await flush(5000);
  await settle(() => box.querySelector(".h-ride")?.getAttribute("data-scene") === "done");
  expect(box.querySelector(".h-ride-n")?.textContent).toMatch(/^\d+mL\/kg\/min$/);
  expect(box.querySelector(".h-ride")?.textContent).not.toContain("For reference only");
  expect(box.querySelector(".h-ride")?.textContent).toContain("The ride report gives the final value.");
  expect(box.querySelector(".h-bike-goal")?.textContent).toBe("You held three steady minutes.");
  Reflect.deleteProperty(navigator, "wakeLock");
});

test("a bike someone else is on, one resetting after a ride, and a ride the desk ended each say so plainly", async () => {
  vi.setSystemTime(NOW);
  const known = async (d: Deps) => {
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  };
  const taken = await open(`s/${DEV}`, async (d) => {
    bike(d);
    d.bike = { ...d.bike, start: async () => ({ ok: false, code: "busy" }) };
    await known(d);
  });
  await asked(taken.box);
  await click(button(taken.box, "Start Test"));
  await settle(() => !!taken.box.textContent?.includes("The device is in use. Try again later."));
  const resetting = await open(`s/${DEV}`, async (d) => {
    bike(d);
    d.bikeLive = (_, on) => {
      on.state({ state: "unavailable", detail: "releasing", since: null, open: 0 });
      return () => {};
    };
    await known(d);
  });
  await settle(() => !!resetting.box.textContent?.includes("The bike is resetting after the last ride."));
  const ended = await open(`s/${DEV}`, async (d) => {
    bike(d, { open: true });
    const session = { id: "s", state: "closed" as const, from: NOW - 600_000, to: NOW, reason: "desk" as const, result: null };
    d.bike = {
      ...d.bike,
      check: async () => ({ ok: true, session, taken: 0, bad: 0, unsaved: false }) as Awaited<ReturnType<Deps["bike"]["check"]>>,
    };
    await known(d);
  });
  await settle(() => !!ended.box.textContent?.includes("The desk ended this ride."));
});

test("a saved ride without a VO2 max still gets its ticket, saying why, and the bike can be ridden again", async () => {
  vi.setSystemTime(NOW);
  const from = NOW - 180_000;
  const { box } = await open(`s/${DEV}`, async (d) => {
    bike(d, { open: true });
    const session = { id: "ride-1", state: "closed" as const, from, to: NOW, reason: "idle" as const, result: "ready" as const };
    d.bike = {
      ...d.bike,
      check: async () => ({ ok: true, session, taken: 0, bad: 0, unsaved: false }) as Awaited<ReturnType<Deps["bike"]["check"]>>,
    };
    await d.db.rpc.ingest({
      doc: {
        v: 1,
        id: "ride-1",
        uid: "did:zu:test-person",
        device: DEV,
        src: `lab:${DEV}`,
        at: from,
        tz: 0,
        obs: [
          { code: "x:bike/session", v: null, u: "", t: from, end: NOW },
          { code: "x:bike/power_avg", v: 118, u: "W", t: from },
          { code: "x:bike/hr_avg", v: 129, u: "/min", t: from },
        ],
      },
    });
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  });
  await flush(2_500);
  await settle(() => !!box.querySelector('button[aria-label="Stamp"]'));
  expect(box.textContent).toContain("No pedalling for 60 seconds, so the test ended.");
  expect([...box.querySelectorAll("dl > div")].map((x) => x.textContent)).toEqual(["Average power118W", "Time03:00"]);
  expect(box.querySelector(".h-tk-w")?.textContent).toBeTruthy();
  await click(box.querySelector('button[aria-label="Stamp"]'));
  await click(button(box, "Ride again"));
  await settle(() => button(box, "Start Test")?.hasAttribute("disabled") === false);
});

test("a bike in use can't be started, but the rider can continue their own ride from another phone", async () => {
  vi.setSystemTime(NOW);
  let started: string[] = [];
  const page = await open(`s/${DEV}`, async (d) => {
    started = bike(d);
    d.bikeLive = (_, on) => {
      on.state({ state: "in_use", detail: null, since: NOW - 600_000, open: 1 });
      on.sample({ at: NOW, power: 120, cadence: 80, speed: 0, distance: 0, hr: 120 });
      return () => {};
    };
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  });
  await settle(() => !!page.box.textContent?.includes("Someone is riding this bike."));
  expect(button(page.box, "Start Test")?.hasAttribute("disabled")).toBe(true);
  await click(button(page.box, "Continue my ride"));
  await settle(() => started.length === 1);
});

test("the rider's own phone never shows the in-use notice over their ride", async () => {
  vi.setSystemTime(NOW);
  const page = await open(`s/${DEV}`, async (d) => {
    bike(d, { open: true });
    d.bikeLive = (_, on) => {
      on.state({ state: "in_use", detail: null, since: NOW, open: 1 });
      on.sample({ at: NOW, power: 120, cadence: 80, speed: 0, distance: 0, hr: 120 });
      return () => {};
    };
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  });
  await settle(() => !!button(page.box, "End Test"));
  expect(page.box.textContent).not.toContain("Someone is riding this bike.");
  expect(button(page.box, "Continue my ride")).toBeUndefined();
});

test("a phone whose ride was continued on another phone says so, and can't end it or claim the result", async () => {
  vi.setSystemTime(NOW);
  const at = (state: "open" | "closed") => async (d: Deps) => {
    bike(d, { open: true });
    d.bikeLive = (_, on) => {
      on.state({ state: state === "open" ? "in_use" : "available", detail: null, since: NOW - 600_000, open: state === "open" ? 1 : 0 });
      on.sample({ at: NOW, power: 120, cadence: 80, speed: 0, distance: 0, hr: 120 });
      return () => {};
    };
    const session = {
      id: "s",
      state,
      from: NOW - 600_000,
      to: state === "open" ? null : NOW,
      reason: null,
      result: state === "open" ? null : ("ready" as const),
      moved: true,
    };
    d.bike = {
      ...d.bike,
      check: async () => ({ ok: true, session, taken: 0, bad: 1, unsaved: false }) as Awaited<ReturnType<Deps["bike"]["check"]>>,
    };
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 80, NOW - 86_400_000);
  };
  const riding = await open(`s/${DEV}`, at("open"));
  await settle(() => !!riding.box.textContent?.includes("This ride continued on your other phone. End it there, or continue here."));
  expect(button(riding.box, "End Test")).toBeUndefined();
  await settle(() => !!button(riding.box, "Continue my ride"));
  const done = await open(`s/${DEV}`, at("closed"));
  await settle(() => !!done.box.textContent?.includes("its result is saved there"));
  expect(done.box.textContent).not.toContain("saved on this device");
  await settle(() => button(done.box, "Start Test")?.hasAttribute("disabled") === false);
});

test("a steady ride whose heart rate is too low is told the heart rate it needs, not a countdown it can't finish", async () => {
  vi.setSystemTime(NOW);
  let push: ((at: number, power: number, hr: number) => void) | undefined;
  const { box } = await open(`s/${DEV}`, async (d) => {
    bike(d, { open: true });
    d.bikeLive = (_, on) => {
      on.state({ state: "in_use", detail: null, since: NOW, open: 1 });
      push = (at, power, hr) => on.sample({ at, power, cadence: 75, speed: 25, distance: 0, hr });
      return () => {};
    };
    await d.profile.set({ birth: "1986-05" });
    await weigh(d, 75, NOW - 86_400_000);
  });
  await asked(box);
  await settle(() => !!box.querySelector(".h-vo2"));
  vi.setSystemTime(NOW + 15 * 60_000);
  await act(async () => {
    for (let s = 0; s < 15 * 60; s++) push?.(NOW + s * 1000, 60, 112);
  });
  await flush(5000);
  expect(box.querySelector(".h-bike-goal")?.textContent).toMatch(
    /^Heart rate 112\. Add power until it reaches 1\d\d, then hold that pace\.$/,
  );
  expect(box.querySelector(".h-ride-n")?.textContent).toBe("112/min");
});

const mineAs = (d: Deps, session: Record<string, unknown>, over: Record<string, unknown> = {}) => {
  bike(d, { open: true });
  d.bike = {
    ...d.bike,
    check: async () =>
      ({
        ok: true,
        session: { id: "s", state: "open", from: NOW, to: null, reason: null, result: null, ...session },
        taken: 0,
        bad: 0,
        unsaved: false,
        older: 0,
        ...over,
      }) as Awaited<ReturnType<Deps["bike"]["check"]>>,
  };
};
const known = async (d: Deps) => {
  await d.profile.set({ birth: "1986-05" });
  await weigh(d, 80, NOW - 86_400_000);
};

test("a result this device can't read is never called saved", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`s/${DEV}`, async (d) => {
    mineAs(d, { state: "closed", from: NOW - 600_000, to: NOW, reason: "user", result: "ready" }, { bad: 1 });
    await known(d);
  });
  await settle(() => !!box.textContent?.includes("this device couldn’t read it"));
  expect(box.textContent).not.toContain("is saved on this device");
});

test("ending a ride without a connection says why, next to the button", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`s/${DEV}`, async (d) => {
    mineAs(d, {});
    d.bike.stop = async () => ({ ok: false, code: "network" });
    await known(d);
  });
  await settle(() => !!button(box, "End early"));
  await click(button(box, "End early"));
  await settle(() => !!box.querySelector(".h-bike-ride")?.textContent?.includes("Can’t reach the server."));
});

test("a phone that loses the live stream isn't told to check the strap", async () => {
  vi.setSystemTime(NOW);
  let drop: (() => void) | undefined;
  const { box } = await open(`s/${DEV}`, async (d) => {
    mineAs(d, {});
    d.bikeLive = (_, on) => {
      on.connected(true);
      on.state({ state: "in_use", detail: null, since: NOW, open: 1 });
      drop = () => on.connected(false);
      return () => {};
    };
    await known(d);
  });
  await settle(() => !!button(box, "End early"));
  await act(async () => drop?.());
  vi.setSystemTime(NOW + 20_000);
  await flush(1_000);
  await settle(() => !!box.textContent?.includes("The bike keeps recording your ride."));
  expect(box.textContent).not.toContain("Check the strap");
});

test("an old ride of one's own doesn't hide that someone else is riding", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`s/${DEV}`, async (d) => {
    mineAs(d, { state: "closed", from: NOW - 3 * 86_400_000, to: NOW - 3 * 86_400_000 + 600_000, reason: "user", result: "ready" });
    d.bikeLive = (_, on) => {
      on.state({ state: "in_use", detail: null, since: NOW, open: 1 });
      return () => {};
    };
    await known(d);
  });
  await settle(() => !!box.textContent?.includes("Someone is riding this bike."));
  expect(button(box, "Continue my ride")).toBeTruthy();
});

const FD = "forcedecks-01";
function plates(d: Deps, results: Awaited<ReturnType<Deps["fd"]["check"]>>[], registered: unknown[] = []) {
  d.fd.kind = async () => ({ ok: true, kind: "forcedecks", name: "VALD ForceDecks", state: "available", since: 0 });
  d.fd.saved = async () => ({ ext: "e", feed: "f", label: "K7Q2" });
  d.fd.follow = (_, w) => {
    const r = results.length > 1 ? results.shift() : results[0];
    if (r) w.onResult(r);
    return () => {};
  };
  d.fd.followDevice = () => () => {};
  d.fd.register = async (_, p) => {
    registered.push(p);
    return { ok: true, label: "K7Q2", state: "ready" };
  };
}
const fdView = (profile: "ready" | "failed", lease: "open" | null) => ({
  ok: true as const,
  view: {
    profile: { state: profile, label: "K7Q2", name: null, code: null },
    lease: lease ? { state: lease, since: NOW, code: null } : null,
  },
  taken: 0,
  ids: [],
  bad: 0,
  unsaved: false,
});

test("a profile the plates failed to make is made again from the kept details", async () => {
  vi.setSystemTime(NOW);
  const registered: unknown[] = [];
  const { box } = await open(`s/${FD}`, async (d) => {
    plates(d, [fdView("failed", null)], registered);
    await d.profile.set({ birth: "1986-05", gender: "Female" });
  });
  await settle(() => !!button(box, "Try Again"));
  await click(button(box, "Try Again"));
  await settle(() => registered.length === 1);
  expect(registered).toEqual([{ birth: "1986-05", gender: "Female" }]);
  await settle(() => !!button(box, "Start, then put your phone down"));
});

test("opened offline, the plates' page finds the person's own running test once it can ask", async () => {
  vi.setSystemTime(NOW);
  const { box } = await open(`s/${FD}`, (d) => plates(d, [{ ok: false, code: "network" }, fdView("ready", "open")]));
  await settle(() => !!box.textContent?.includes("Can’t reach the server."));
  expect(button(box, "Start, then put your phone down")).toBeUndefined();
  await click(button(box, "Try Again"));
  await settle(() => !!box.textContent?.includes("Put your phone down"));
});
