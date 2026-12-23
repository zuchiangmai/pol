// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type CityState, SETTLE } from "../src/state.ts";
import { DROP, HOLD } from "../src/steady.ts";
import { type Device, device, modelOf } from "./rig.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let models: CityState[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(data.NOW);
});
afterEach(() => {
  for (const m of models) m.dispose();
  models = [];
  vi.useRealTimers();
});

function rig(over: Partial<Device> = {}): { m: CityState; d: Device; told: { mark: number; sheet: number } } {
  const d = device(over);
  const m = modelOf(d);
  models.push(m);
  const told = { mark: 0, sheet: 0 };
  m.sources.mark.subscribe(() => told.mark++);
  m.sources.sheet.subscribe(() => told.sheet++);
  return { m, d, told };
}

test("a status that changes nothing tells no one, and the parts that did not change keep their reference", () => {
  const { m, d, told } = rig({ status: data.DOWN });
  const mark = m.sources.mark.getSnapshot();
  const sheet = m.sources.sheet.getSnapshot();
  for (let i = 0; i < 20; i++) {
    d.status = { ...data.DOWN };
    m.again();
  }
  expect(told).toEqual({ mark: 0, sheet: 0 });
  expect(m.sources.mark.getSnapshot()).toBe(mark);
  expect(m.sources.sheet.getSnapshot()).toBe(sheet);

  d.status = data.UP;
  m.again();
  vi.advanceTimersByTime(HOLD + 100);
  expect(told).toEqual({ mark: 2, sheet: 2 });
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: { text: "", tone: "dot" }, line: undefined, link: "up" });
  expect(m.sources.sheet.getSnapshot().note).toBeUndefined();
  expect(m.sources.sheet.getSnapshot().others).toBe(sheet.others);
  expect(m.sources.sheet.getSnapshot().here).toBe(sheet.here);
});

test("a way that comes back is 正在连接… until it has stayed, and one that comes and goes never says the city was back", () => {
  const { m, d } = rig({ status: data.DOWN, places: [] });
  const said = new Set<string | undefined>();
  const look = (): void => void said.add(m.sources.mark.getSnapshot().word?.text);
  for (let i = 0; i < 10; i++) {
    d.status = data.UP;
    m.again();
    look();
    vi.advanceTimersByTime(1000);
    look();
    d.status = data.DOWN;
    m.again();
    look();
    vi.advanceTimersByTime(2000);
    look();
  }
  expect(said).toEqual(new Set(["正在连接…", "离线"]));
  d.status = data.UP;
  m.again();
  expect(m.sources.mark.getSnapshot()).toMatchObject({
    word: { text: "正在连接…", tone: "quiet" },
    line: { text: "更新于 今天 21:24", flow: "seek" },
    link: "retrying",
  });
  expect(m.sources.sheet.getSnapshot().note).toBe("正在连接…");
  vi.advanceTimersByTime(HOLD + 100);
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined, link: "up" });
});

test("a moment's drop says nothing; one that holds is 离线", () => {
  const { m, d } = rig({ places: [] });
  d.status = data.DOWN;
  m.again();
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined, link: "retrying" });
  vi.advanceTimersByTime(DROP - 500);
  d.status = data.UP;
  m.again();
  vi.advanceTimersByTime(DROP);
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined, link: "up" });
  d.status = data.DOWN;
  m.again();
  vi.advanceTimersByTime(DROP + 100);
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: { text: "离线", tone: "quiet" }, link: "down" });
});

test("with no way to the city the word is 离线 and the line says how old what is here is", () => {
  const { m } = rig({ status: data.DOWN });
  expect(m.sources.mark.getSnapshot()).toEqual({
    word: { text: "离线", tone: "quiet" },
    line: { text: "更新于 今天 21:24", flow: "off" },
    visit: "visitor",
    link: "down",
    syncedWhen: "今天 21:24",
  });
  expect(m.sources.sheet.getSnapshot().note).toBe("离线 · 更新于 今天 21:24");
});

test("mark carries syncedWhen, pending count, and cut flag for the compact status pill and popover", () => {
  const { m, d } = rig({
    status: { ...data.DOWN, pending: 2, cut: [{ to: "did:zu:city", type: "ev/*" }] },
    places: [],
  });
  expect(m.sources.mark.getSnapshot()).toMatchObject({
    syncedWhen: "今天 21:24",
    pending: 2,
    cut: true,
  });
  d.status = { ...data.DOWN, syncedAt: undefined, pending: 0, cut: [] };
  m.again();
  expect(m.sources.mark.getSnapshot().syncedWhen).toBeUndefined();
  expect(m.sources.mark.getSnapshot().pending).toBeUndefined();
  expect(m.sources.mark.getSnapshot().cut).toBeUndefined();
});

test("records on their way get a word and move the line only once they have waited a moment", () => {
  const { m, d } = rig({ places: data.PLACES.map((p) => ({ ...p, fresh: false })) });
  d.status = data.SENDING;
  m.again();
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined });
  expect(m.sources.sheet.getSnapshot().note).toBe("2 项未发送");
  vi.advanceTimersByTime(1600);
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: { text: "正在发送 2 项", tone: "busy" }, line: { text: "", flow: "send" } });
  d.status = data.UP;
  m.again();
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: { text: "", flow: "sent" } });
  vi.advanceTimersByTime(1300);
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined });
  d.status = data.SENDING;
  m.again();
  vi.advanceTimersByTime(500);
  d.status = data.UP;
  m.again();
  expect(m.sources.mark.getSnapshot()).toMatchObject({ word: undefined, line: undefined });
});

test("records written with no way to the city wait at this device's end of the road", () => {
  const { m } = rig({ status: { ...data.DOWN, pending: 2 }, places: [] });
  expect(m.sources.mark.getSnapshot().line).toEqual({ text: "更新于 今天 21:24", flow: "off", parked: 2 });
});

test("an identity the directory lacks is said in place of what waits, and the line does not move: what waits waits at this end", () => {
  const { m, d } = rig({ places: data.PLACES.map((p) => ({ ...p, fresh: false })) });
  d.status = data.UNREGISTERED;
  m.again();
  vi.advanceTimersByTime(1600);
  expect(m.sources.mark.getSnapshot()).toMatchObject({
    word: { text: "身份未注册", tone: "bad" },
    line: { text: "", flow: "wait", parked: 2 },
  });
  expect(m.sources.sheet.getSnapshot().note).toBe("身份未注册 · 2 项未发送");
  d.status = { ...data.UP, held: "registering" };
  m.again();
  expect(m.sources.mark.getSnapshot().word).toEqual({ text: "正在 PLC 注册", tone: "busy" });
  const other = rig({ status: { ...data.UP, held: "registering" }, places: [] }).m;
  expect(other.sources.mark.getSnapshot().word).toBeUndefined();
  vi.advanceTimersByTime(1600);
  expect(other.sources.mark.getSnapshot().word).toEqual({ text: "正在 PLC 注册", tone: "busy" });
});

test("a first read moves the line both ways and says how much is here, and its end shows green for a moment before the line goes", () => {
  const { m, d } = rig({ status: data.FIRST });
  expect(m.sources.mark.getSnapshot().line).toEqual({ text: "同步中", flow: "both", progress: 3 / 7 });
  d.status = data.UP;
  m.again();
  expect(m.sources.mark.getSnapshot().line).toEqual({ text: "同步中", flow: "both", progress: 3 / 7 });
  vi.advanceTimersByTime(SETTLE + 100);
  expect(m.sources.mark.getSnapshot().line).toEqual({ text: "", flow: "done" });
  vi.advanceTimersByTime(1300);
  expect(m.sources.mark.getSnapshot().line).toBeUndefined();
});

test("sets read for the first time one after another are one first read: 同步中 all along, and green once", () => {
  const { m, d } = rig({ status: data.FIRST, places: [] });
  const flows: (string | undefined)[] = [];
  for (let i = 0; i < 6; i++) {
    d.status = { ...data.FIRST, first: { done: i, of: 6 } };
    m.again();
    vi.advanceTimersByTime(300);
    flows.push(m.sources.mark.getSnapshot().line?.flow);
    d.status = data.UP;
    m.again();
    vi.advanceTimersByTime(SETTLE - 500);
    flows.push(m.sources.mark.getSnapshot().line?.flow);
  }
  expect(new Set(flows)).toEqual(new Set(["both"]));
  vi.advanceTimersByTime(600);
  expect(m.sources.mark.getSnapshot().line?.flow).toBe("done");
});

test("how the person stands here: a visitor, one who waits, a resident, a coordinator, no one", () => {
  const { m, d } = rig();
  const now = () => [m.sources.mark.getSnapshot().visit, m.sources.sheet.getSnapshot().standing, m.sources.sheet.getSnapshot().visiting];
  expect(now()).toEqual(["visitor", "visitor", true]);
  d.waits = true;
  m.again();
  expect(now()).toEqual(["waiting", "waiting", true]);
  expect(m.sources.sheet.getSnapshot().waiting).toBe(true);
  d.view = { me: data.ME, loaded: true, resident: true, roles: [] };
  m.again();
  expect(now()).toEqual([undefined, "resident", false]);
  d.view = { me: data.ME, loaded: true, resident: true, roles: ["coordinator"] };
  m.again();
  expect(now()).toEqual([undefined, "coordinator", false]);
  d.view = { loaded: true, resident: false, roles: [] };
  m.again();
  expect(now()).toEqual([undefined, undefined, false]);
});

test("the other cities kept here, not this one: how the person stands in each, something new, whether × removes it", () => {
  const { m, d } = rig();
  expect(m.sources.sheet.getSnapshot().others).toEqual([
    { did: "did:zu:chiangmaichiangmaichiang", name: "清迈", standing: "resident", fresh: true, member: true },
    { did: "did:zu:dalidalidalidalidalidalida", name: "大理", standing: "visitor", fresh: false, member: false },
  ]);
  expect(m.sources.mark.getSnapshot().word).toEqual({ text: "", tone: "dot" });
  m.go("did:zu:chiangmaichiangmaichiang");
  m.forget("did:zu:dalidalidalidalidalidalida");
  d.places = d.places.filter((p) => p.name !== "大理").map((p) => ({ ...p, fresh: false }));
  m.again();
  expect(m.sources.sheet.getSnapshot().others.map((o) => o.name)).toEqual(["清迈"]);
  expect(m.sources.mark.getSnapshot().word).toBeUndefined();
  expect(d.did).toEqual(["show did:zu:chiangmaichiangmaichiang", "forget did:zu:dalidalidalidalidalidalida"]);
});

test("a closed city (zumind 0184) is listed with when it closed, as the page's list of cities gives it", () => {
  const closed = data.CLOSED_PLACE.closed;
  const { m } = rig({ places: [...data.PLACES, data.CLOSED_PLACE] });
  expect(m.sources.sheet.getSnapshot().others.at(-1)).toEqual({
    did: "did:zu:seasideseasideseasidesea",
    name: "海边村",
    standing: "resident",
    fresh: false,
    member: true,
    closed,
  });
  expect(m.sources.sheet.getSnapshot().others[0]).not.toHaveProperty("closed");
});

test("a city is found by its name a moment after it is typed; an answer to what was typed before is dropped", async () => {
  const waiting = new Map<string, (found: readonly (typeof data.FOUND)[number][]) => void>();
  const { m, d } = rig({ search: (q) => new Promise((resolve) => waiting.set(q, resolve)) });
  m.look("z");
  m.look("zu");
  await vi.advanceTimersByTimeAsync(300);
  expect(d.did).toEqual(["search zu"]);
  m.look("zut");
  await vi.advanceTimersByTimeAsync(300);
  waiting.get("zut")?.([data.FOUND[0] as (typeof data.FOUND)[number]]);
  await vi.advanceTimersByTimeAsync(0);
  waiting.get("zu")?.(data.FOUND);
  await vi.advanceTimersByTimeAsync(0);
  expect(m.sources.sheet.getSnapshot().found?.map((f) => f.name)).toEqual(["测试城"]);
  m.look("  ");
  expect(m.sources.sheet.getSnapshot().found).toBeUndefined();
});

test("前往 by an address goes to its city, or says it is none; by a name, to the first other city found, or says none is", async () => {
  const { m, d } = rig({
    add: async (address) => address === "zuchiangmai.com",
    search: async (q) => (q === "zu" ? data.FOUND : q === "测试" ? [data.FOUND[0] as (typeof data.FOUND)[number]] : []),
  });
  await m.goTo("example.com");
  expect(m.sources.sheet.getSnapshot().wrong).toBe("address");
  m.look("zuchiangmai.com");
  expect(m.sources.sheet.getSnapshot().wrong).toBeUndefined();
  await m.goTo("zuchiangmai.com");
  expect(m.sources.sheet.getSnapshot().wrong).toBeUndefined();
  await m.goTo("zu");
  await m.goTo("火星城");
  expect(m.sources.sheet.getSnapshot().wrong).toBe("name");
  await m.goTo("测试");
  expect(m.sources.sheet.getSnapshot().wrong).toBeUndefined();
  expect(m.sources.sheet.getSnapshot().going).toBe(false);
  expect(d.did).toEqual([
    "add example.com",
    "add zuchiangmai.com",
    "search zu",
    "pick https://zuchiangmai.com",
    "search 火星城",
    "search 测试",
  ]);
  m.pick(data.FOUND[0] as (typeof data.FOUND)[number]);
  expect(d.did).toHaveLength(6);
});

test("asking to join signs once; one that cannot be signed says why, and the next ask clears it", async () => {
  let settle: { done(): void; fail(err: Error): void } | undefined;
  const { m, d } = rig({
    apply: () =>
      new Promise<void>((resolve, reject) => {
        settle = { done: resolve, fail: reject };
      }),
  });
  const first = m.join();
  expect(m.sources.sheet.getSnapshot().joining).toBe(true);
  await m.join();
  settle?.fail(new Error("无法连接到本城。这一步需要联网。"));
  await first;
  expect(m.sources.sheet.getSnapshot()).toMatchObject({ joining: false, joinFailed: "无法连接到本城。这一步需要联网。" });
  const second = m.join();
  expect(m.sources.sheet.getSnapshot().joinFailed).toBeUndefined();
  d.waits = true;
  settle?.done();
  await second;
  expect(m.sources.sheet.getSnapshot()).toMatchObject({ joining: false, joinFailed: undefined, waiting: true });
  expect(d.did).toEqual(["apply", "apply"]);
});

test("the sheet opens and closes", () => {
  const { m, told } = rig();
  m.open();
  expect(m.sources.sheet.getSnapshot().open).toBe(true);
  m.open();
  m.close();
  expect(m.sources.sheet.getSnapshot().open).toBe(false);
  expect(told.sheet).toBe(2);
});

test("while only the person can register their identity again, the sheet says so as something to press, and a press closes it and asks them", () => {
  const { m, d } = rig({ status: data.UNREGISTERED });
  expect(m.sources.sheet.getSnapshot().held).toBe(true);
  m.open();
  m.need();
  expect(m.sources.sheet.getSnapshot().open).toBe(false);
  expect(d.did).toEqual(["need"]);
  d.status = { ...data.UNREGISTERED, link: "down" };
  m.again();
  vi.advanceTimersByTime(DROP + 100);
  expect(m.sources.sheet.getSnapshot().held).toBe(false);
});
