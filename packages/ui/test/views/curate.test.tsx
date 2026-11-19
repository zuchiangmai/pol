// @vitest-environment happy-dom
//
// 策展 as the device draws it: the app's desk handed to V0.2's curate view,
// the queue on the page, and the steps on an event reaching the desk.

import type { CurateCity, CurateDesk, CurateEvent } from "@pol/app-kit/views/curate";
import { guarded } from "@pol/boot/sandbox";
import { SlotService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../../src/index.ts";

// The words are V0.2's language packs; these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(SlotService);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const CITY = "did:zu:city";
const ME = "did:zu:curatorcurator";
const HOST = "did:zu:hosthosthosthost";
const DAY = 86_400_000;

function eventOf(title: string, start: number, review: CurateEvent["review"]): CurateEvent {
  return {
    id: `${HOST}~${title}`,
    host: HOST,
    by: HOST,
    at: start - DAY,
    title,
    about: "带上杯子。",
    place: "一楼客厅",
    start,
    end: start + 2 * 3_600_000,
    tz: "",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    agenda: [],
    steps: [],
    cover: "",
    tint: "",
    review,
    why: "",
    reviewBy: "",
    reviewAt: 0,
    everListed: review === "ok",
    trash: null,
    src: null,
    autoBy: "",
    hosts: [HOST],
    going: new Map(),
    pending: false,
  };
}

/** A desk as 策展 would hand it over, kept in memory; what it is asked to do is written down. */
function desk() {
  const listeners = new Set<() => void>();
  const did: string[] = [];
  const soon = Date.now() + 2 * DAY;
  let world = new Map<string, CurateEvent>(
    [eventOf("读书会", soon, "wait"), eventOf("夜跑", soon + DAY, "wait"), eventOf("晚餐", soon, "ok")].map((e) => [e.id, e]),
  );
  const city: CurateCity = { id: CITY, name: "测试城", logo: "", places: ["屋顶"], members: new Set([ME, HOST]) };
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const set = (list: readonly CurateEvent[], patch: Partial<CurateEvent>): void => {
    world = new Map(world);
    for (const e of list) world.set(e.id, { ...e, ...patch });
    say();
  };
  const api: CurateDesk = {
    me: ME,
    load: () => {},
    mine: () => [city],
    reviews: () => true,
    world: () => world,
    cityEvents: (_c, w = world) => [...w.values()].filter((e) => !e.trash),
    binned: (_c, w = world) => [...w.values()].filter((e) => e.trash),
    async pass(_c, list) {
      did.push(`pass:${list.map((e) => e.title).join(",")}`);
      set(list, { review: "ok", everListed: true });
      return true;
    },
    async decline(_c, list, why) {
      did.push(`decline:${list.map((e) => e.title).join(",")}:${why}`);
      set(list, { review: "no", why });
      return true;
    },
    async bin(_c, e, on) {
      did.push(`bin:${e.title}:${on}`);
      return true;
    },
    laterInSeries: () => [],
    async setHosts(_c, e, hosts) {
      did.push(`hosts:${e.title}:${hosts.length}`);
      return true;
    },
    async addPlace(_c, name) {
      did.push(`place:${name}`);
      return true;
    },
    async removePlace(_c, name) {
      did.push(`unplace:${name}`);
      return true;
    },
    logOf: () => [],
    online: () => true,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    pick: () => city,
    follow: () => {},
    coverOf: () => "",
  };
  return { api, did };
}

function place(path = ""): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path, went, go: (to) => went.push(`go:${to}`), to: (to) => went.push(`to:${to}`), home: () => went.push("home") };
}

const show = (api: CurateDesk) => root.plugin(guarded({ inject: ["slots"], apply: (ctx: Context) => void ctx.slots.show("curate", api) }, "curate"));

test("V0.2's curate draws the city's queue from the desk", async () => {
  const { api } = desk();
  await show(api);
  expect(root.ui.has("curate")).toBe(true);
  const box = root.ui.surface("curate", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".cu-rows");

  // The rail: the city and the person's office; the inbox first, with the two waiting.
  expect(box.querySelector(".cu-rail .cu-switch b")?.textContent).toBe("测试城");
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("待审核");
  expect(box.querySelector(".cu-nav .cu-badge")?.textContent).toBe("2");
  expect([...box.querySelectorAll(".cu-rows .cu-what b")].map((b) => b.textContent)).toEqual(["读书会", "夜跑"]);
  expect(box.querySelector(".cu-lhead span")?.textContent).toBe("2 场待审核");
  expect(box.querySelector(".cu-net")?.textContent).toBe("已连接中继");
});

test("approving and sending back in the drawer reach the desk", async () => {
  const { api, did } = desk();
  await show(api);
  const at = place(`${CITY}/inbox/${HOST}~读书会`);
  const box = root.ui.surface("curate", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".cu-drawer");
  expect(box.querySelector(".cu-dtitle")?.textContent).toBe("读书会");

  const steps = [...box.querySelectorAll(".cu-drawer .cu-actions button")];
  expect(steps.map((b) => b.textContent)).toEqual(["通过", "驳回", "删除"]);
  (steps[0] as HTMLElement).click();
  await settle();
  expect(did).toEqual(["pass:读书会"]);
  // Done with this one, the view moves on (os.go; with no app installed under that name here, the shell's way is the workshop).
  expect(at.went).toHaveLength(1);
  // Now on the calendar, its one step is 撤回: a sheet asks for a reason, then it is signed.
  await vi.waitFor(() => expect([...box.querySelectorAll(".cu-drawer .cu-actions button")].map((b) => b.textContent)).toEqual(["撤回", "删除"]));
  (box.querySelector(".cu-drawer .cu-actions button") as HTMLElement).click();
  await vi.waitFor(() => expect(document.querySelector(".sheet [data-why]")).not.toBeNull(), { timeout: 5000 });
  expect(document.querySelector(".sheet .cu-sheet-t")?.textContent).toBe("撤回「读书会」");
  (document.querySelector(".sheet [data-why]") as HTMLTextAreaElement).value = "和晚餐撞了";
  (document.querySelector(".sheet [data-yes]") as HTMLElement).click();
  await settle();
  expect(did).toEqual(["pass:读书会", "decline:读书会:和晚餐撞了"]);
});

test("the places section lists the usual places and adds one through the desk", async () => {
  const { api, did } = desk();
  await show(api);
  const box = root.ui.surface("curate", place(`${CITY}/places`)) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".cu-add");
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("地点");
  expect(box.querySelector(".cu-pad b")?.textContent).toBe("屋顶");
  // Hosts wrote 一楼客厅 three times; it is offered, and 添加 adds it.
  const offered = box.querySelector(".cu-card:not(.cu-flush)") as HTMLElement;
  expect(offered.querySelector("h3")?.textContent).toBe("主办填写过的地点");
  expect(offered.querySelector("li b")?.textContent).toBe("一楼客厅");
  (offered.querySelector("li button:last-child") as HTMLElement).click();
  await settle();
  expect(did).toEqual(["place:一楼客厅"]);
});
