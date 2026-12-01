import { type FakeService, failure, start, type TestDevice } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import * as sola from "../src/index.ts";
import type { SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ADA = "did:zu:ada";
const CY = "did:zu:cy";
const BOB = "did:zu:vic";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const START = NOW + DAY;
const END = START + HOUR;
const REF = `${BOB}~talk`;
const HOLD = `${BOB}~h1`;
const EVE = "did:zu:eve";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function service() {
  const pushed: ValueMap[] = [];
  const cancelled: string[] = [];
  let fail: Error | undefined;
  let gate: Promise<void> | undefined;
  let entered: (() => void) | undefined;
  const fake: FakeService = async (call, input) => {
    if (call === "state") return { on: true, broken: false, account: { id: "9", name: "city-account" } };
    if (call === "push") {
      if (fail) {
        const err = fail;
        fail = undefined;
        throw err;
      }
      pushed.push(input);
      if (gate) {
        const wait = gate;
        gate = undefined;
        entered?.();
        await wait;
      }
      const id = typeof input.id === "string" ? input.id : String(pushed.length + 4);
      return { id, url: `https://sola.day/event/detail/${id}`, status: "published" };
    }
    if (call === "cancel") {
      cancelled.push(String(input.id));
      return {};
    }
    return {};
  };
  return {
    fake,
    pushed,
    cancelled,
    failNext(err: Error): void {
      fail = err;
    },
    holdNext(): { readonly inside: Promise<void>; readonly release: () => void } {
      let release = (): void => undefined;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const inside = new Promise<void>((resolve) => {
        entered = resolve;
      });
      return { inside, release };
    },
  };
}

type Rule = "review" | "direct";
type Standing = "wait" | "no" | "ok";

function city(me: string, roles: ("coordinator" | "curator")[], svc: FakeService, rule: Rule = "review"): TestDevice {
  const device = start(sola, { me, roles, residents: [ADA, CY], now: NOW, services: { sola: svc } });
  device.office("coordinator", [ADA]);
  device.office("curator", [CY]);
  device.seed(CY, { type: "ev/places", key: "policy", to: CITY, at: NOW - DAY, body: { allowVisitors: false } });
  device.seed(ADA, {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - DAY,
    body: { group: "42", on: true, name: "c", nickname: "Our City" },
  });
  device.seed(CY, { type: "sola/rule", key: "rule", to: CITY, at: NOW - DAY, body: { policy: "auto", kind: "meetup", venues: [] } });
  device.seed(ADA, { type: "space/item", key: "room", to: CITY, at: NOW - DAY, body: { name: "Hall A", rule } });
  return device;
}

const talk = (extra: object = {}) => ({
  type: "ev/event",
  key: "talk",
  to: CITY,
  body: { title: "夜谈", start: START, end: END, place: "Hall A", about: "", tz: "Asia/Bangkok", ...extra },
});

const hold = (at: number, extra: object = {}) => ({
  type: "space/hold",
  key: "h1",
  to: CITY,
  at,
  body: { space: "room", start: START, end: END, title: "夜谈", ref: REF, ...extra },
});

const spaceReview = (ok: boolean, at: number, key = HOLD, slot: { start: number; end: number } = { start: START, end: END }) => ({
  type: "space/review",
  key,
  to: CITY,
  at,
  body: { ok, ...(ok ? {} : { why: "维修中" }), space: "room", ...slot },
});

const eventReview = (ok: boolean, at: number) => ({ type: "ev/review", key: REF, to: CITY, at, body: { ok } });

const capability = (enabled: boolean, at: number, event = REF) => ({
  type: "ev/capability",
  key: `${event}~sola`,
  to: CITY,
  at,
  body: { event, capability: "sola", enabled },
});

const layerOn = async (device: TestDevice): Promise<SolaModel> => {
  const model = device.model<SolaModel>("sola");
  await model.refresh();
  await settle();
  return model;
};
const now = (model: SolaModel) => model.sources.layer.getSnapshot();
const pushes = (device: TestDevice) => device.calls.filter((c) => c.call === "push" || c.call === "cancel");

function seedCell(device: TestDevice, space: Standing, review: Standing): void {
  device.seed(BOB, { ...talk(), at: NOW - 5000 });
  device.seed(BOB, hold(NOW - 4000));
  if (space !== "wait") device.seed(ADA, spaceReview(space === "ok", NOW - 3000));
  if (review !== "wait") device.seed(CY, eventReview(review === "ok", NOW - 2000));
  device.seed(CY, { type: "sola/pick", key: REF, to: CITY, at: NOW - 1000, body: { send: true } });
}

describe("D6: an event in a managed space goes out only once the space and the event are both approved", () => {
  const standings: readonly Standing[] = ["wait", "no", "ok"];
  for (const rule of ["review", "direct"] as const)
    for (const space of standings)
      for (const review of standings) {
        const goes = review === "ok" && (rule === "direct" ? space !== "no" : space === "ok");
        test(`${rule === "review" ? "managed" : "unmanaged"} space ${space}, event review ${review}: ${goes ? "sent" : "nothing queued"}`, async () => {
          const sl = service();
          const device = city(CY, ["curator"], sl.fake, rule);
          seedCell(device, space, review);
          const api = await layerOn(device);
          if (goes) {
            expect(sl.pushed).toHaveLength(1);
            expect(now(api).status?.events[REF]?.state).toBe("sent");
            return;
          }
          expect(pushes(device)).toEqual([]);
          expect(device.records("sola/sent")).toEqual([]);
          const e = now(api).events.get(REF);
          if (!e) throw new Error("no event");
          if ((rule === "review" || space === "no") && review !== "no")
            expect(e.space).toMatchObject({ name: "Hall A", standing: space, ...(space === "no" ? { why: "维修中" } : {}) });
          if (review === "no") expect(e.space).toBeNull();
          if ((rule === "review" || space === "no") && space !== "ok" && review !== "no") {
            await expect(api.retry(e)).rejects.toThrow("空间审批通过后才能发送到 Social Layer");
            expect(pushes(device)).toEqual([]);
          }
        });
      }

  test("an unmanaged space carries no space standing on the event", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake, "direct");
    seedCell(device, "wait", "ok");
    const api = await layerOn(device);
    expect(now(api).events.get(REF)?.space).toBeNull();
  });

  test("an explicit decline of a directly booked space takes back an event already sent", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake, "direct");
    seedCell(device, "ok", "ok");
    const api = await layerOn(device);
    expect(sl.pushed).toHaveLength(1);

    device.tick(1000);
    device.seed(ADA, spaceReview(false, NOW + 500));
    await api.refresh();
    await settle();
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "no", why: "维修中" });
    expect(sl.cancelled).toEqual(["5"]);
    expect(now(api).status?.events[REF]?.state).toBe("unlisted");
  });

  test("an event that lost its directly booked slot to an earlier booking is not sent", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake, "direct");
    device.seed(ADA, { ...hold(NOW - 6000, { ref: undefined, title: "维修" }), key: "fix" });
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, capability(true, NOW - 4500));
    device.seed(CY, eventReview(true, NOW - 2000));
    const api = await layerOn(device);
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "no", why: "该时段已有安排" });
    expect(pushes(device)).toEqual([]);
  });

  test("an approved event with no space review waits for the space: nothing goes out until a space officer approves", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, capability(true, NOW - 4500));
    device.seed(CY, eventReview(true, NOW - 2000));
    const api = await layerOn(device);
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "wait" });
    expect(pushes(device)).toEqual([]);
    const e = now(api).events.get(REF);
    if (!e) throw new Error("no event");
    await expect(api.retry(e)).rejects.toThrow("空间审批通过后才能发送到 Social Layer");

    device.tick(1000);
    device.seed(ADA, spaceReview(true, NOW + 500, `ev:${REF}`));
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
    expect(now(api).status?.events[REF]?.state).toBe("sent");
  });

  test("an explicit space decline takes back an event already sent", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    seedCell(device, "ok", "ok");
    const api = await layerOn(device);
    expect(sl.pushed).toHaveLength(1);

    device.tick(1000);
    device.seed(ADA, spaceReview(false, NOW + 500));
    await api.refresh();
    await settle();
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "no", why: "维修中" });
    expect(sl.cancelled).toEqual(["5"]);
    expect(now(api).status?.events[REF]?.state).toBe("unlisted");
    expect(sl.pushed).toHaveLength(1);
  });

  test("two officers' space reviews read in any order: the newest decides, whichever arrived first", async () => {
    const declinedLast = service();
    const a = city(CY, ["curator"], declinedLast.fake);
    a.seed(BOB, { ...talk(), at: NOW - 5000 });
    a.seed(BOB, hold(NOW - 4000));
    a.seed(BOB, capability(true, NOW - 4500));
    a.seed(CY, spaceReview(false, NOW - 1500));
    a.seed(CY, eventReview(true, NOW - 2000));
    a.seed(ADA, spaceReview(true, NOW - 3000));
    await layerOn(a);
    expect(pushes(a)).toEqual([]);

    const approvedLast = service();
    const b = city(CY, ["curator"], approvedLast.fake);
    b.seed(ADA, spaceReview(true, NOW - 1500));
    b.seed(CY, eventReview(true, NOW - 2000));
    b.seed(CY, spaceReview(false, NOW - 3000));
    b.seed(BOB, hold(NOW - 4000));
    b.seed(BOB, { ...talk(), at: NOW - 5000 });
    b.seed(BOB, capability(true, NOW - 4500));
    await layerOn(b);
    expect(approvedLast.pushed).toHaveLength(1);
  });

  test("an event review that lands after the space approval sends it then, once", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, hold(NOW - 4000));
    device.seed(ADA, spaceReview(true, NOW - 3000));
    device.seed(BOB, capability(true, NOW - 2500));
    const api = await layerOn(device);
    expect(pushes(device)).toEqual([]);
    device.seed(CY, eventReview(true, NOW - 2000));
    await api.refresh();
    await settle();
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
  });
});

describe("the host's switch and a retry", () => {
  test("a switch turned on with no network waits as pending, then goes out once", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    device.seed(CY, { ...talk(), at: NOW - 5000 });
    device.seed(CY, { type: "sola/pick", key: `${CY}~talk`, to: CITY, at: NOW - 4000, body: { send: false } });
    const api = await layerOn(device);
    expect(pushes(device)).toEqual([]);
    const e = now(api).events.get(`${CY}~talk`);
    if (!e) throw new Error("no event");

    device.online(false);
    await api.pick(e, true);
    await settle();
    expect(now(api).picks.get(e.id)).toMatchObject({ host: true, pending: true });
    expect(sl.pushed).toEqual([]);
    expect(device.records("sola/sent")).toEqual([]);

    device.online(true);
    await api.refresh();
    await settle();
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
    expect(now(api).picks.get(e.id)).toMatchObject({ host: true, pending: false });
  });

  test("a retry after a failed update sends to the same Social Layer event, and twice at once sends once", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, hold(NOW - 4000));
    device.seed(ADA, spaceReview(true, NOW - 3000));
    device.seed(CY, eventReview(true, NOW - 2000));
    device.seed(BOB, capability(true, NOW - 1500));
    const api = await layerOn(device);
    expect(sl.pushed).toHaveLength(1);

    sl.failNext(failure("refused", "Social Layer is busy", "sola", "push"));
    device.tick(1000);
    device.seed(BOB, { ...talk({ title: "夜谈 · 改期" }), at: NOW + 1000 });
    await api.refresh();
    await settle();
    expect(now(api).status?.events[REF]).toMatchObject({ state: "failed", id: "5", said: "Social Layer is busy" });

    const e = now(api).events.get(REF);
    if (!e) throw new Error("no event");
    await Promise.all([api.retry(e), api.retry(e)]);
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(2);
    expect(sl.pushed.at(-1)).toMatchObject({ id: "5", event: { title: "夜谈 · 改期" } });
    expect(now(api).status?.events[REF]).toMatchObject({ state: "sent", id: "5" });
  });
});

describe("who signed the hold and when the event is now", () => {
  test("a hold someone else signed for the event's slot does not approve its space, even once an officer approves that hold", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(EVE, { ...hold(NOW - 4000), key: "h9" });
    device.seed(ADA, spaceReview(true, NOW - 3000, `${EVE}~h9`));
    device.seed(CY, eventReview(true, NOW - 2000));
    device.seed(CY, { type: "sola/pick", key: REF, to: CITY, at: NOW - 1000, body: { send: true } });
    const api = await layerOn(device);
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "wait" });
    expect(pushes(device)).toEqual([]);
  });

  test("a sent event moved to a new time keeps its listing and sends no update until the new slot is approved", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake);
    seedCell(device, "ok", "ok");
    const api = await layerOn(device);
    expect(sl.pushed).toHaveLength(1);

    const later = { start: START + 2 * HOUR, end: END + 2 * HOUR };
    device.tick(1000);
    device.seed(BOB, { ...talk(later), at: NOW + 500 });
    await api.refresh();
    await settle();
    expect(now(api).events.get(REF)?.space).toMatchObject({ standing: "wait" });
    expect(sl.cancelled).toEqual([]);
    expect(sl.pushed).toHaveLength(1);
    expect(now(api).status?.events[REF]?.state).toBe("sent");

    device.tick(1000);
    device.seed(BOB, { ...hold(NOW + 1200, later), key: "h2" });
    device.seed(ADA, spaceReview(true, NOW + 1500, `${BOB}~h2`, later));
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(2);
    expect(sl.pushed.at(-1)).toMatchObject({ id: "5", event: { start: later.start } });
  });
});

describe("the event's Social Layer capability", () => {
  const direct = (svc: FakeService) => city(CY, ["curator"], svc, "direct");

  test("a fresh approved event with the capability off is not sent under the auto policy, and goes out once a host turns it on", async () => {
    const sl = service();
    const device = direct(sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(CY, eventReview(true, NOW - 2000));
    const api = await layerOn(device);
    expect(pushes(device)).toEqual([]);
    const e = now(api).events.get(REF);
    if (!e) throw new Error("no event");
    expect(e.enabled).toBe(false);
    await expect(api.retry(e)).rejects.toThrow("本场未开启 Social Layer");

    device.tick(1000);
    device.seed(BOB, capability(true, NOW + 500));
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
  });

  const listed = (state = "sent") => ({
    type: "sola/sent",
    key: REF,
    to: CITY,
    at: NOW - 3000,
    body: { state, id: "5", url: "https://sola.day/event/detail/5", at: NOW - 3000, mark: "an-older-mark" },
  });

  test("an event a reviewer listed before the switch existed keeps getting its updates with no capability record", async () => {
    const sl = service();
    const device = direct(sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(CY, eventReview(true, NOW - 4000));
    device.seed(CY, listed());
    const api = await layerOn(device);
    expect(now(api).events.get(REF)?.enabled).toBe(true);
    expect(sl.pushed.map((p) => p.id)).toEqual(["5"]);
  });

  test("a listing nobody with office signed, or one already taken down, proves nothing", async () => {
    for (const [by, state] of [
      [BOB, "sent"],
      [CY, "unlisted"],
    ] as const) {
      const sl = service();
      const device = direct(sl.fake);
      device.seed(BOB, { ...talk(), at: NOW - 5000 });
      device.seed(CY, eventReview(true, NOW - 4000));
      device.seed(by, listed(state));
      const api = await layerOn(device);
      expect(now(api).events.get(REF)?.enabled).toBe(false);
      expect(sl.pushed).toEqual([]);
    }
  });

  test("a guest's capability record turns nothing on", async () => {
    const sl = service();
    const device = direct(sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(CY, eventReview(true, NOW - 2000));
    device.seed(EVE, capability(true, NOW - 1000));
    await layerOn(device);
    expect(pushes(device)).toEqual([]);
  });

  test("switched off after it went out: no more updates, the link stays, and a cancellation still goes out", async () => {
    const sl = service();
    const device = direct(sl.fake);
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, capability(true, NOW - 4500));
    device.seed(CY, eventReview(true, NOW - 2000));
    const api = await layerOn(device);
    expect(sl.pushed).toHaveLength(1);

    device.tick(1000);
    device.seed(BOB, capability(false, NOW + 500));
    device.seed(BOB, { ...talk({ title: "夜谈 · 改名" }), at: NOW + 600 });
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
    expect(sl.cancelled).toEqual([]);
    expect(now(api).status?.events[REF]).toMatchObject({ state: "sent", url: "https://sola.day/event/detail/5" });

    device.tick(1000);
    device.seed(BOB, { ...talk({ cancelled: true }), at: NOW + 1600 });
    await api.refresh();
    await settle();
    expect(sl.cancelled).toEqual(["5"]);
  });
});

describe("a send reads the event as it stands right before it goes", () => {
  test("an event declined while another one is being sent is not sent", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake, "direct");
    const other = `${BOB}~late`;
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, { ...talk({ start: START + DAY, end: END + DAY }), key: "late", at: NOW - 5000 });
    device.seed(BOB, capability(true, NOW - 4500));
    device.seed(BOB, capability(true, NOW - 4500, other));
    device.seed(CY, eventReview(true, NOW - 3000));
    device.seed(CY, { ...eventReview(true, NOW - 3000), key: other });
    const held = sl.holdNext();
    const api = device.model<SolaModel>("sola");
    const loading = api.refresh();
    await held.inside;
    device.seed(CY, { ...eventReview(false, NOW - 100), key: other });
    held.release();
    await loading;
    await settle();
    await api.refresh();
    await settle();
    expect(sl.pushed).toHaveLength(1);
    expect(device.records("sola/sent").map((r) => r.header.key)).toEqual([REF]);
  });

  test("a retry of an event no longer on the calendar is refused and sends nothing", async () => {
    const sl = service();
    const device = city(CY, ["curator"], sl.fake, "direct");
    device.seed(BOB, { ...talk(), at: NOW - 5000 });
    device.seed(BOB, capability(true, NOW - 4500));
    const api = await layerOn(device);
    const e = now(api).events.get(REF);
    if (!e) throw new Error("no event");
    await expect(api.retry({ ...e, id: `${BOB}~ghost`, review: "ok" })).rejects.toThrow("找不到这场活动");
    expect(pushes(device)).toEqual([]);
  });
});

describe("the Social Layer account the city sends as", () => {
  test("is shown to reviewers and to hosts of an event here, and to nobody else", async () => {
    for (const [who, roles, sees] of [
      [CY, ["curator"], true],
      [BOB, [], true],
      [EVE, [], false],
    ] as const) {
      const device = city(who, [...roles], service().fake, "direct");
      device.seed(ADA, {
        type: "sola/bind",
        key: "bind",
        to: CITY,
        at: NOW - DAY + 1,
        body: { group: "42", on: true, name: "c", nickname: "Our City", account: { id: "9", name: "city-account" } },
      });
      device.seed(BOB, { ...talk(), at: NOW - 5000 });
      const api = await layerOn(device);
      expect(now(api).bind?.account ?? null).toEqual(sees ? { id: "9", name: "city-account" } : null);
      expect(now(api).status?.account ?? null).toEqual(sees ? { id: "9", name: "city-account" } : null);
    }
  });
});
