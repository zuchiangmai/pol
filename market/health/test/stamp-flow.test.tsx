// @vitest-environment happy-dom

import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";
import type { FetchResult } from "../src/client/devices/forcedecks/fd-self-flow.ts";
import { flush, openApp } from "./open-app.tsx";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));
vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {}
      close() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

type Page = Awaited<ReturnType<typeof openApp>>;

const button = (box: Element, text: string) =>
  [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(text));
const tap = async (box: Element, text: string) => {
  const b = button(box, text);
  if (!b) throw new Error(`no button ${text} in: ${box.querySelector(".h-page")?.textContent}`);
  await act(async () => b.click());
  await flush();
};
const save = async (d: Deps, id: string, device: string, at: number, obs: object[]) => {
  const r = await d.db.rpc.ingest({ doc: { v: 1, id, uid: "did:zu:t", src: `lab:${device}`, at, tz: 0, obs } });
  expect(r.outcome).toBe("saved");
};
const person = (d: Deps) => {
  d.profile.get = async () => ({ birth: "1986-05", gender: "Female" });
};

async function stampThenHome({ box, went, show }: Page, title: string, figure: string) {
  await flush(3_000);
  expect(box.querySelector(".h-page")?.textContent).toContain(figure);
  await tap(box, "盖章");
  expect(box.querySelector(".h-fin")?.getAttribute("data-phase")).toBe("stamped");
  expect(box.querySelector(".h-fin [role=status]")?.textContent).toBe("第 1 枚");
  await tap(box, "返回首页");
  expect(went.at(-1)).toBe("health");
  await show("");
  await flush(2_000);
  const card = [...box.querySelectorAll(".h-ci-c")].find((c) => c.textContent?.includes(title));
  expect(card?.getAttribute("data-state")).toBe("done");
  expect(card?.textContent).toContain(figure);
  expect(document.querySelector("dialog[open]")?.textContent ?? "").not.toContain("收下");
}

test("SECA: one tap starts, the scan opens by itself, and the stamp is given once", async () => {
  let ready: number | null = null;
  const page = await openApp("s/seca-mbca-01", async (d) => {
    person(d);
    d.deviceKind = async () => ({ ok: true, kind: "seca", name: "SECA mBCA Pro" });
    d.seca.idp = async () => "1234567890";
    d.seca.pending = async () => null;
    d.seca.shouldWarn = async () => ({ warn: false, queue: 0 });
    d.seca.start = async () => ({ ok: true });
    d.seca.poll = async () => (ready === null ? { state: "waiting" } : { state: "ready", at: ready, device: "seca-mbca-01" });
  });
  await tap(page.box, "开始");
  expect(page.box.textContent).toContain("放下手机");
  const at = Date.now();
  await save(page.deps, "scan-1", "seca-mbca-01", at, [
    { code: "x:body_skeletal_muscle_mass", v: 24.6, u: "kg" },
    { code: "loinc:41982-0", v: 27.4, u: "%" },
    { code: "x:seca/zsmi", v: 0.4, u: "{#}" },
  ]);
  ready = at;
  await flush(5_000);
  await stampThenHome(page, "体脂与肌肉", "24.6");
});

test("SECA: a second window that lost the result to the first still shows the scan", async () => {
  let gone = false;
  const page = await openApp("s/seca-mbca-01", async (d) => {
    person(d);
    d.deviceKind = async () => ({ ok: true, kind: "seca", name: "SECA mBCA Pro" });
    d.seca.idp = async () => "1234567890";
    d.seca.pending = async () => null;
    d.seca.shouldWarn = async () => ({ warn: false, queue: 0 });
    d.seca.start = async () => ({ ok: true });
    d.seca.poll = async () => ({ state: gone ? "none" : "waiting" });
  });
  await tap(page.box, "开始");
  await save(page.deps, "scan-2", "seca-mbca-01", Date.now(), [
    { code: "x:body_skeletal_muscle_mass", v: 24.6, u: "kg" },
    { code: "x:seca/zsmi", v: 0.4, u: "{#}" },
  ]);
  gone = true;
  await flush(5_000);
  await stampThenHome(page, "体脂与肌肉", "24.6");
});

const jumps = (at: number, hs: number[]) => hs.map((v, i) => ({ code: "x:fd/cmj/jump_height_imp_mom", v, u: "cm", t: at + i * 9_000 }));

type Lease = { state: "open" | "closed"; since: number; code: null };

function decks(d: Deps, from: Lease | null = null) {
  let lease = from;
  let on: ((r: FetchResult) => void) | undefined;
  const say = (ids: string[] = []) =>
    on?.({
      ok: true,
      view: { profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2", code: null }, lease },
      taken: ids.length,
      ids,
      bad: 0,
      unsaved: false,
    } as FetchResult);
  d.deviceKind = async () => ({ ok: true, kind: "forcedecks", name: "VALD ForceDecks", state: "available", since: 0 });
  d.fd.saved = async () => ({ ext: "e", feed: "f", label: "K7Q2" }) as Awaited<ReturnType<Deps["fd"]["saved"]>>;
  d.fd.followDevice = () => () => {};
  d.fd.follow = (_, o) => {
    on = o.onResult;
    say();
    return () => {};
  };
  d.fd.start = async () => {
    lease = { state: "open", since: Date.now(), code: null };
    return { ok: true };
  };
  return async (id: string, hs: number[], end = true, at = Date.now()) => {
    await save(d, id, "forcedecks-01", at, jumps(at, hs));
    if (lease && end) lease = { ...lease, state: "closed" };
    await act(async () => say([id]));
    await flush();
  };
}

test("ForceDecks: jumps open by themselves, and testing again shows the steps, never the last ticket", async () => {
  let land: ReturnType<typeof decks> | undefined;
  const page = await openApp("s/forcedecks-01", async (d) => {
    person(d);
    land = decks(d);
  });
  await tap(page.box, "开始");
  expect(page.box.textContent).toContain("放下手机");
  await land?.("jump-1", [36.3, 37.5]);
  await flush(3_000);
  await tap(page.box, "盖章");
  await tap(page.box, "再测一次");
  await tap(page.box, "开始");
  expect(page.box.textContent).toContain("放下手机");
  expect(page.box.textContent).toContain("K7Q2");
  expect(page.box.querySelector(".h-fin")).toBeNull();
  await land?.("jump-2", [30.1]);
  await flush(3_000);
  expect(page.box.querySelector(".h-tk-n")?.textContent).toContain("30.1");
  expect(page.box.textContent).toContain("这次到访已经盖过章");
});

test("ForceDecks: a late result from before this test keeps the steps, and says it is an earlier one", async () => {
  let land: ReturnType<typeof decks> | undefined;
  const page = await openApp("s/forcedecks-01", (d) => {
    person(d);
    land = decks(d);
  });
  await tap(page.box, "开始");
  await land?.("old", [28.2], false, Date.now() - 10 * 60_000);
  await flush(3_000);
  expect(page.box.textContent).toContain("放下手机");
  expect(page.box.querySelector(".h-fin")).toBeNull();
  expect(page.box.textContent).toContain("之前");
  await land?.("jump-1", [37.5]);
  await flush(3_000);
  expect(page.box.querySelector(".h-tk-n")?.textContent).toContain("37.5");
});

test("a scanned device or room never shows another name while it opens", async () => {
  for (const [kind, name] of [
    [{ kind: "room", name: "E1 East", tz: "Asia/Bangkok", sides: [] }, "E1 East"],
    [{ kind: "seca", name: "SECA mBCA Pro" }, "体脂与肌肉"],
  ] as const) {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    let answer = () => {};
    const page = await openApp("s/any-01", (d) => {
      const asked = new Promise<void>((ok) => {
        answer = ok;
      });
      d.deviceKind = async () => {
        await asked;
        return { ok: true, ...kind } as never;
      };
    });
    const title = () => page.box.querySelector(".h-top h1")?.textContent;
    expect(title()).toBe("正在打开…");
    expect(page.box.querySelector(".h-top-wait")).toBeTruthy();
    await act(async () => answer());
    await flush(1_000);
    expect(title()).toBe(name);
    expect(document.activeElement?.textContent).toBe(name);
  }
});

test("the visit number waits for the results instead of starting at 1", async () => {
  let answer = () => {};
  const page = await openApp("s/seca-mbca-01", (d) => {
    person(d);
    d.deviceKind = async () => ({ ok: true, kind: "seca", name: "SECA mBCA Pro" });
    d.seca.idp = async () => "1234567890";
    d.seca.pending = async () => null;
    d.seca.shouldWarn = async () => ({ warn: false, queue: 0 });
    const { rpc } = d.db;
    const asked = new Promise<void>((ok) => {
      answer = ok;
    });
    const bodyScans: typeof rpc.bodyScans = async (...args) => {
      await asked;
      return rpc.bodyScans(...args);
    };
    d.db.rpc = new Proxy(rpc, { get: (on, k) => (k === "bodyScans" ? bodyScans : Reflect.get(on, k)) });
  });
  expect(page.box.querySelector(".h-tk-h h2")).toBeTruthy();
  expect(page.box.querySelector(".h-tk-h")?.textContent).not.toContain("到访");
  await act(async () => answer());
  await flush(1_000);
  expect(page.box.querySelector(".h-tk-h")?.textContent).toContain("第 1 次到访");
});

test("ForceDecks: a page reloaded during the test opens its result, even while the test is still running", async () => {
  let land: ReturnType<typeof decks> | undefined;
  const page = await openApp("s/forcedecks-01", (d) => {
    person(d);
    land = decks(d, { state: "open", since: Date.now() - 30_000, code: null });
  });
  expect(page.box.textContent).toContain("放下手机");
  await land?.("jump-1", [36.3, 37.5], false);
  await flush(3_000);
  expect(page.box.querySelector(".h-tk-n")?.textContent).toContain("37.5");
  expect(button(page.box, "盖章")).toBeDefined();
});

test("ForceDecks: the stamp given on the test page isn't offered again on the dashboard", async () => {
  let land: ReturnType<typeof decks> | undefined;
  const page = await openApp("s/forcedecks-01", async (d) => {
    person(d);
    land = decks(d);
  });
  await tap(page.box, "开始");
  await land?.("jump-1", [36.3, 37.5]);
  await stampThenHome(page, "弹跳与爆发力", "37.5");
});

test("DynaMo: a finished session is found by its id and stamped", async () => {
  let session: object | null = null;
  let on: ((r: never) => void) | undefined;
  const page = await openApp("s/dynamo-01", async (d) => {
    person(d);
    d.deviceKind = async () => ({ ok: true, kind: "dynamo", name: "VALD DynaMo Plus", state: "available", since: 0 });
    d.dynamoLive = (_, o) => {
      o.state({ state: "available", detail: "idle", since: null, open: 0 } as never);
      return () => {};
    };
    d.dynamo.saved = async () => null;
    d.dynamo.follow = (_, o) => {
      on = o.onResult as never;
      return () => {};
    };
    d.dynamo.start = async (_, p) => {
      session = { id: "dyn-s1", state: "open", from: Date.now(), to: null, result: null, reason: null, ...p };
      return { ok: true, session: "dyn-s1" };
    };
  });
  await tap(page.box, "开始测左手");
  const at = Date.now();
  await save(page.deps, "dyn-s1", "dynamo-01", at, [
    { code: "x:dynamo/session", v: null, u: "", t: at, end: at + 20_000, s: "left" },
    { code: "x:dynamo/movement", v: "grip", u: "", t: at, s: "left" },
    { code: "x:dynamo/force_max", v: 401, u: "N", t: at, s: "left" },
    { code: "x:dynamo/bad_s", v: 0, u: "s", t: at, s: "left" },
  ]);
  const closed = { ...(session ?? {}), state: "closed", to: at + 20_000, result: "ready", reason: "user" };
  await act(async () => on?.({ ok: true, session: closed, taken: 1, bad: 0, unsaved: false, older: 0 } as never));
  await flush();
  await stampThenHome(page, "握力", "401");
});

test("the bike: a finished ride is found by its session id and stamped", async () => {
  let on: ((r: never) => void) | undefined;
  let from = 0;
  const page = await openApp("s/kickr-01", async (d) => {
    person(d);
    const at = { ms: Date.now() - 86_400_000, tz_min: 0 };
    await d.db.rpc.enterManual({ entries: [{ metric: "loinc:29463-7", value: 62, unit: "kg", at }] });
    d.deviceKind = async () => ({ ok: true, kind: "bike", name: "KICKR BIKE SHIFT", state: "available", since: 0 });
    d.bikeLive = (_, o) => {
      o.state({ state: "available", detail: "idle", since: null, open: 0 } as never);
      o.sample({ at: Date.now(), power: 0, cadence: 0, speed: 0, distance: 0, hr: 89 } as never);
      return () => {};
    };
    d.bike.saved = async () => null;
    d.bike.follow = (_, o) => {
      on = o.onResult as never;
      return () => {};
    };
    d.bike.start = async () => {
      from = Date.now();
      return { ok: true, session: "ride-s1" };
    };
  });
  await tap(page.box, "开始");
  await save(page.deps, "ride-s1", "kickr-01", from, [
    { code: "x:bike/session", v: null, u: "", t: from, end: from + 300_000 },
    { code: "x:bike/power_avg", v: 118, u: "W", t: from },
    { code: "x:bike/hr_avg", v: 129, u: "/min", t: from },
  ]);
  const closed = { id: "ride-s1", state: "closed", from, to: from + 300_000, reason: "user", result: "ready" };
  await act(async () => on?.({ ok: true, session: closed, taken: 1, bad: 0, unsaved: false } as never));
  await flush();
  await stampThenHome(page, "VO2 Max", "118");
});

test("a card that is due opens the guide, and the last report is one tap away and leads back to it", async () => {
  const { box, went, show } = await openApp("", async (d) => {
    person(d);
    const at = Date.now() - 20 * 86_400_000;
    await save(d, "jump-old", "forcedecks-01", at, [{ code: "x:fd/cmj/jump_height_imp_mom", v: 31.5, u: "cm" }]);
  });
  await flush(2_000);
  const arrive = async () => {
    await show((went.at(-1) ?? "").replace(/^health\/?/, ""));
    await flush(1_000);
  };
  const leave = async () => {
    await act(async () => box.querySelector<HTMLButtonElement>(".h-back")?.click());
    await arrive();
  };
  const follow = async (text: string) => {
    await tap(box, text);
    await arrive();
  };
  await act(async () => box.querySelector<HTMLButtonElement>('.h-ci-c[data-state="late"]')?.click());
  await arrive();
  expect(went.at(-1)).toBe("health/check-in/fd");
  expect(box.querySelector(".h-top p")?.textContent).toMatch(/^上次检测：/);
  await follow("上次报告");
  expect(went.at(-1)).toBe("health/fd");
  expect(box.querySelector(".h-page")?.textContent).toContain("31.5");
  await leave();
  expect(went.at(-1)).toBe("health/check-in/fd");
  await leave();
  expect(went.at(-1)).toBe("health");
  await show("fd");
  await leave();
  expect(went.at(-1)).toBe("health");
});

test("the guide of a station never used names the device and offers no report", async () => {
  const { box } = await openApp("check-in/fd", person);
  await flush(2_000);
  expect(box.querySelector(".h-top p")?.textContent).toBe("VALD ForceDecks");
  expect(button(box, "上次报告")).toBeUndefined();
});
