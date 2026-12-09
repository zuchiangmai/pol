import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as plaza from "../src/index.ts";
import type { PlazaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const CURATOR = "did:zu:curator";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function setup(
  options: {
    readonly me?: string;
    readonly roles?: readonly ("curator" | "coordinator")[];
    readonly offline?: boolean;
    readonly hangHost?: boolean;
  } = {},
) {
  const device = start(plaza, {
    me: options.me ?? CURATOR,
    city: CITY,
    roles: options.roles ?? ["curator"],
    residents: [CURATOR, HOST, GUEST],
    now: NOW,
    offline: options.offline ?? true,
    hangHost: options.hangHost ?? true,
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "stars",
    to: CITY,
    body: { title: "Stargazing Night", start: NOW - DAY, end: NOW - DAY + 2 * HOUR, place: "Rooftop", about: "Telescopes and tea" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "longevity",
    to: CITY,
    body: { title: "Longevity Forum", start: NOW - 2 * DAY, end: NOW - 2 * DAY + 2 * HOUR, place: "Main Hall", about: "Sleep science" },
  });
  device.seed(HOST, {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "note", title: "Telescope recap", text: "Clear skies over the hills", event: `${HOST}~stars` },
  });
  device.seed(HOST, {
    type: "arc/item",
    key: "n2",
    to: CITY,
    body: { kind: "note", title: "Longevity notes", text: "Circadian rhythms", event: `${HOST}~longevity` },
  });
  const model = device.model<PlazaModel>("plaza");
  return { device, model };
}

describe("plaza commands", () => {
  test("pass schema and offline dead-host checks", async () => {
    const { device, model } = setup({ offline: true, hangHost: true });
    await device.settle();
    expect(checkCommandSchemas("plaza", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("plaza", model.commands)).toEqual([]);
    device.dispose();
  });

  test("list searches by query, filters by tab/rule, and show inspects by short code", async () => {
    const { device, model } = setup();
    await device.settle();
    const listed = await model.commands.list.run({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.events.length).toBe(2);
    const stars = listed.data.events.find((e) => e.id === `${HOST}~stars`);
    expect(stars).toBeDefined();
    if (!stars) return;

    const searched = await model.commands.list.run({ q: "telescope" });
    expect(searched.ok).toBe(true);
    if (searched.ok) {
      expect(searched.data.events.map((e) => e.id)).toEqual([`${HOST}~stars`]);
      expect(searched.data.events[0]?.hitReason).toBe("Telescope recap");
    }

    const shown = await model.commands.show.run({ id: stars.code });
    expect(shown.ok).toBe(true);
    if (shown.ok) {
      expect(shown.data.id).toBe(`${HOST}~stars`);
      expect(shown.data.event?.title).toBe("Stargazing Night");
    }

    const missing = await model.commands.show.run({ id: "missing-code" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_found");
      expect(missing.error.nextStep).toBeTruthy();
    }

    const rulesRes = await model.commands.rules.run({});
    expect(rulesRes.ok).toBe(true);
    if (rulesRes.ok) {
      expect(rulesRes.data.rules.length).toBeGreaterThan(0);
    }
    device.dispose();
  });

  test("present, pin, movePin, setCover, and configure resolve short codes and enforce permissions", async () => {
    const { device, model } = setup();
    await device.settle();
    const listed = await model.commands.list.run({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    const [first, second] = listed.data.events;
    expect(first && second).toBeTruthy();
    if (!first || !second) return;

    const hid = await model.commands.present.run({ id: first.code, on: false });
    expect(hid.ok).toBe(true);
    const afterHide = await model.commands.list.run({ tab: "hidden" });
    expect(afterHide.ok).toBe(true);
    if (afterHide.ok) expect(afterHide.data.events.map((e) => e.id)).toEqual([first.id]);

    expect((await model.commands.pin.run({ id: first.code, on: true })).ok).toBe(true);
    expect((await model.commands.pin.run({ id: second.code, on: true })).ok).toBe(true);
    expect((await model.commands.movePin.run({ id: first.code, direction: "up" })).ok).toBe(true);
    expect((await model.commands.setCover.run({ id: first.code, cover: "bafkreicover" })).ok).toBe(true);

    const cfg = await model.commands.configure.run({ mode: "manual", showSoon: false });
    expect(cfg.ok).toBe(true);
    if (cfg.ok) {
      expect(cfg.data.config.mode).toBe("manual");
      expect(cfg.data.config.showSoon).toBe(false);
    }

    device.as(GUEST, [], true);
    await device.settle();
    const denied = await model.commands.present.run({ id: first.code, on: false });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.nextStep).toBeTruthy();
    }
    device.dispose();
  });

  test("cold-start headless CLI commands resolve without UI subscribers, settle(), or prior list", async () => {
    const first = setup({ offline: true, hangHost: true });
    const hid = await first.model.commands.present.run({ id: `${HOST}~stars`, on: false });
    expect(hid.ok).toBe(true);
    const shown = await first.model.commands.show.run({ id: `${HOST}~stars` });
    expect(shown.ok).toBe(true);
    if (shown.ok) expect(shown.data.exposure).toBe("hidden");
    first.device.dispose();

    const second = setup({ offline: true, hangHost: true });
    const pinned = await second.model.commands.pin.run({ id: `${HOST}~longevity`, on: true });
    expect(pinned.ok).toBe(true);
    second.device.dispose();
  });

  test("present, pin, movePin, and setCover return not_found with zero writes for missing events", async () => {
    const { device, model } = setup();
    await device.settle();
    expect(device.records("plaza/show")).toHaveLength(0);

    const outcomes = await Promise.all([
      model.commands.present.run({ id: "missing-event", on: true }),
      model.commands.pin.run({ id: "missing-event", on: true }),
      model.commands.movePin.run({ id: "missing-event", direction: "up" }),
      model.commands.setCover.run({ id: "missing-event", cover: "bafkreimissing" }),
    ]);

    for (const out of outcomes) {
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("not_found");
        expect(out.error.retryable).toBe(false);
        expect(out.error.nextStep).toBeTruthy();
      }
    }
    expect(device.records("plaza/show")).toHaveLength(0);
    device.dispose();
  });

  test("list, show, and rules support cursor pagination and omit nextCursor when exhausted", async () => {
    const { device, model } = setup();
    device.seed(HOST, {
      type: "arc/item",
      key: "n3",
      to: CITY,
      body: { kind: "link", title: "Slides link", url: "https://zuchiangmai.com/slides", event: `${HOST}~stars` },
    });
    await device.settle();

    const list1 = await model.commands.list.run({ limit: 1 });
    expect(list1.ok).toBe(true);
    if (list1.ok) {
      expect(list1.data.events).toHaveLength(1);
      expect(list1.data.nextCursor).toBe("1");
      const list2 = await model.commands.list.run({ limit: 2, cursor: list1.data.nextCursor ?? "" });
      expect(list2.ok).toBe(true);
      if (list2.ok) {
        expect(list2.data.events).toHaveLength(1);
        expect(list2.data.nextCursor).toBeUndefined();
      }
    }

    const show1 = await model.commands.show.run({ id: `${HOST}~stars`, limit: 1 });
    expect(show1.ok).toBe(true);
    if (show1.ok) {
      expect(show1.data.materials).toHaveLength(1);
      expect(show1.data.nextCursor).toBe("1");
      const show2 = await model.commands.show.run({ id: `${HOST}~stars`, limit: 1, cursor: show1.data.nextCursor ?? "" });
      expect(show2.ok).toBe(true);
      if (show2.ok) {
        expect(show2.data.materials).toHaveLength(1);
        expect(show2.data.nextCursor).toBeUndefined();
      }
    }

    const rulesAll = await model.commands.rules.run({});
    expect(rulesAll.ok).toBe(true);
    if (rulesAll.ok && rulesAll.data.rules.length >= 2) {
      expect(rulesAll.data.nextCursor).toBeUndefined();
      const rules1 = await model.commands.rules.run({ limit: 1 });
      expect(rules1.ok).toBe(true);
      if (rules1.ok) {
        expect(rules1.data.rules).toHaveLength(1);
        expect(rules1.data.nextCursor).toBe("1");
      }
    }
    device.dispose();
  });
});
