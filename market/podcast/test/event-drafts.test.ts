import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, test, vi } from "vitest";
import * as podcastApp from "../src/index.ts";
import type { PodcastModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const BOB = "did:zu:bob";
const EVE = "did:zu:eve";
const COORD = "did:zu:coord";
const START = Date.UTC(2026, 10, 17, 11, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~ev/2026/talk`;

type Device = ReturnType<typeof start>;

function plantEvent(device: Device, podcastOn = true): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "ev/2026/talk",
    to: CITY,
    at: START - 7 * 86_400_000,
    body: { title: "城邦夜谈", start: START, end: START + 3_600_000, place: "4Seas 大厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${TALK}~podcast`,
    to: CITY,
    at: START - 86_400_000,
    body: { event: TALK, capability: "podcast", enabled: podcastOn },
  });
}

function plantTake(device: Device, by: string, key: string, event = TALK): void {
  device.seed(by, {
    type: "tape/take",
    key,
    to: CITY,
    at: START + 3_700_000,
    body: {
      event,
      title: `${key} 录音`,
      start: START + 60_000,
      parts: [
        { n: 0, file: `bafkrei${key}0`, mime: "audio/webm", size: 96_000, t0: 0, dur: 180_000, lv: "" },
        { n: 1, file: `bafkrei${key}1`, mime: "audio/webm", size: 96_000, t0: 180_000, dur: 60_000, lv: "" },
      ],
      marks: [{ at: 65_000, text: "第二个话题" }],
    },
  });
}

function deviceOf(): Device {
  const device = start(podcastApp, { me: HOST, now: NOW, residents: [HOST, BOB] });
  device.office("coordinator", [COORD]);
  return device;
}

async function rowsOf(device: Device) {
  await device.settle();
  const model = device.model<PodcastModel>("podcast");
  await vi.waitFor(() => expect(model.sources.events.getSnapshot().loaded).toBe(true));
  return { model, rows: model.sources.events.getSnapshot().rows };
}

describe("the events source", () => {
  test("has a row for an event with 播客 on and a recording the caller may read, a resident's or their own", async () => {
    const device = deviceOf();
    plantEvent(device);
    plantTake(device, BOB, "bob-take");
    plantTake(device, HOST, "host-take");
    plantTake(device, BOB, "other-event", `${HOST}~elsewhere`);
    const { rows } = await rowsOf(device);
    const row = rows.get(TALK);
    expect(row?.title).toBe("城邦夜谈");
    expect(row?.takes).toBe(2);
    expect(row?.durationMs).toBe(480_000);
  });

  test("has a row even when an old switch says 播客 is off for the event, and none when it has no recording", async () => {
    const off = deviceOf();
    plantEvent(off, false);
    plantTake(off, BOB, "bob-take");
    expect((await rowsOf(off)).rows.size).toBe(1);
    const silent = deviceOf();
    plantEvent(silent);
    expect((await rowsOf(silent)).rows.size).toBe(0);
  });

  test("never counts a recording the caller may not read: a non-resident's, one kept private, or one hidden by the city", async () => {
    const stranger = deviceOf();
    plantEvent(stranger);
    plantTake(stranger, EVE, "eve-take");
    expect((await rowsOf(stranger)).rows.size).toBe(0);

    const kept = deviceOf();
    plantEvent(kept);
    plantTake(kept, BOB, "bob-take");
    kept.seed(BOB, {
      type: "arc/item",
      key: "tape-bob-take",
      to: CITY,
      at: START + 3_800_000,
      body: { kind: "note", title: "bob-take 录音", text: "", event: TALK, private: true },
    });
    expect((await rowsOf(kept)).rows.size).toBe(0);

    const hidden = deviceOf();
    plantEvent(hidden);
    plantTake(hidden, BOB, "bob-take");
    hidden.seed(COORD, { type: "arc/hide", key: `${BOB}~tape-bob-take`, to: CITY, at: START + 3_900_000, body: {} });
    expect((await rowsOf(hidden)).rows.size).toBe(0);
  });

  test("keeps the same snapshot when an unrelated record arrives", async () => {
    const device = deviceOf();
    plantEvent(device);
    plantTake(device, BOB, "bob-take");
    const { model } = await rowsOf(device);
    const before = model.sources.events.getSnapshot();
    device.seed(BOB, { type: "notice/post", key: "other", to: CITY, body: { text: "unrelated" } });
    await device.settle();
    expect(model.sources.events.getSnapshot()).toBe(before);
  });
});

describe("an episode from an event", () => {
  test("is made on this device while offline, once, from every recording the caller may read", async () => {
    const device = deviceOf();
    plantEvent(device);
    plantTake(device, BOB, "bob-take");
    plantTake(device, HOST, "host-take");
    plantTake(device, EVE, "eve-take");
    const { model } = await rowsOf(device);
    device.online(false);
    const id = (await unwrapOutcome(model.commands.createEventDraft.run({ event: TALK }))).id;
    expect((await unwrapOutcome(model.commands.createEventDraft.run({ event: TALK }))).id).toBe(id);
    const drafts = model.sources.studio.getSnapshot().drafts.filter((d) => d.id === id);
    expect(drafts).toHaveLength(1);
    const draft = drafts[0];
    expect(draft?.title).toBe("城邦夜谈");
    expect(draft?.assets.map((a) => a.cid).sort()).toEqual([
      "bafkreibob-take0",
      "bafkreibob-take1",
      "bafkreihost-take0",
      "bafkreihost-take1",
    ]);
    expect(draft?.sessions).toHaveLength(2);
    expect(draft?.chapters.map((c) => c.title)).toEqual(["第二个话题", "第二个话题"]);
  });

  test("is refused when the event offers no recording the caller may read, and nothing is made", async () => {
    const device = deviceOf();
    plantEvent(device);
    plantTake(device, EVE, "eve-take");
    const { model } = await rowsOf(device);
    await expect(unwrapOutcome(model.commands.createEventDraft.run({ event: TALK }))).rejects.toThrow();
    expect(model.sources.studio.getSnapshot().drafts).toHaveLength(0);
  });
});
