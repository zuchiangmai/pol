import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const START = Date.UTC(2026, 10, 17, 11, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

function plant(device: ReturnType<typeof start>, postOn: boolean): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    at: START - 7 * 86_400_000,
    body: { title: "城邦夜谈", start: START, end: START + 3_600_000, place: "4Seas 大厅", about: "", tz: "Asia/Bangkok" },
  });
  device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${TALK}~post`,
    to: CITY,
    at: START - 86_400_000,
    body: { event: TALK, capability: "post", enabled: postOn },
  });
  device.seed(BOB, {
    type: "arc/item",
    key: "notes",
    to: CITY,
    at: START + 3_600_000,
    body: { kind: "note", title: "夜谈纪要", text: "身份可以带走，城只是同步服务器。", event: TALK },
  });
  device.seed(BOB, {
    type: "arc/item",
    key: "secret",
    to: CITY,
    at: START + 3_700_000,
    body: { kind: "note", title: "鲍勃私藏", text: "不应带入别人的草稿", event: TALK, private: true },
  });
  device.seed(HOST, {
    type: "arc/item",
    key: "mine",
    to: CITY,
    at: START + 3_800_000,
    body: { kind: "note", title: "主办私记", text: "只给自己看", event: TALK, private: true },
  });
}

function deviceOf(postOn = true, services?: Record<string, (call: string, input: ValueMap) => Promise<ValueMap>>) {
  const device = start(postApp, { me: HOST, now: NOW, residents: [HOST, BOB], ...(services ? { services } : {}) });
  device.office("coordinator", [COORD]);
  plant(device, postOn);
  return device;
}

describe("the events source", () => {
  test("has a row for an event that switched 发布 on, listing only the materials anyone in the city may read", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.get(TALK)).toBeDefined());
    const row = model.sources.events.getSnapshot().rows.get(TALK);
    expect(row?.title).toBe("城邦夜谈");
    expect(row?.materials).toEqual([`${BOB}~notes`]);
  });

  test("has a row even when an old switch says 发布 is off for the event", async () => {
    const device = deviceOf(false);
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.size).toBe(1));
  });

  test("keeps the same snapshot when an unrelated record arrives", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.size).toBe(1));
    const before = model.sources.events.getSnapshot();
    device.seed(BOB, { type: "notice/post", key: "other", to: CITY, body: { text: "unrelated" } });
    await device.settle();
    expect(model.sources.events.getSnapshot()).toBe(before);
  });
});

describe("drafts from an event", () => {
  test("a warm-up draft is made on this device while offline, once, with the event's title, time, place and link", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.get(TALK)).toBeDefined());
    device.online(false);
    const link = "https://polis.example/events/x";
    const id = await model.createEventDraft({ event: TALK, kind: "promote", link });
    const again = await model.createEventDraft({ event: TALK, kind: "promote", link });
    expect(again).toBe(id);
    const drafts = model.sources.studio.getSnapshot().drafts.filter((d) => d.id === id);
    expect(drafts).toHaveLength(1);
    const draft = drafts[0];
    expect(draft?.event).toBe(TALK);
    expect(draft?.scheduledAt).toBeUndefined();
    expect(model.sources.studio.getSnapshot().posted).toHaveLength(0);
    const text = draft?.segments[0]?.text ?? "";
    expect(text).toContain("城邦夜谈");
    expect(text).toContain("4Seas 大厅");
    expect(text).toContain("2026-11-17 18:00");
    expect(text).toContain(link);
  });

  test("an edited warm-up draft is reused, not overwritten", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.get(TALK)).toBeDefined());
    const id = await model.createEventDraft({ event: TALK, kind: "promote" });
    const draft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
    if (!draft) throw new Error("missing draft");
    await model.saveDraft({ ...draft, segments: [{ id: "s1", text: "改过的预热", media: [] }] });
    await model.createEventDraft({ event: TALK, kind: "promote" });
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.segments[0]?.text).toBe("改过的预热");
  });

  test("a recap draft carries the event and only refs the caller may read, whatever refs were asked for", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().rows.get(TALK)).toBeDefined());
    const all = await model.createEventDraft({ event: TALK, kind: "recap" });
    const recap = model.sources.studio.getSnapshot().drafts.find((d) => d.id === all);
    expect(recap?.event).toBe(TALK);
    expect(recap?.from).toEqual([`${BOB}~notes`]);
    expect(recap?.segments.map((s) => s.text).join("\n")).toContain("身份可以带走");
    expect(recap?.segments.map((s) => s.text).join("\n")).not.toContain("不应带入");
    expect(recap?.segments.map((s) => s.text).join("\n")).not.toContain("只给自己看");

    await model.deleteDraft(all);
    const asked = await model.createEventDraft({
      event: TALK,
      kind: "recap",
      refs: [`${BOB}~secret`, `${HOST}~mine`, `${BOB}~notes`, "did:zu:evil~forged"],
    });
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === asked)?.from).toEqual([`${BOB}~notes`]);
  });

  test("refuses an event it does not know, and makes no draft", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.events.getSnapshot().loaded).toBe(true));
    const before = model.sources.studio.getSnapshot().drafts.length;
    await expect(model.createEventDraft({ event: `${BOB}~nope`, kind: "promote" })).rejects.toThrow();
    expect(model.sources.studio.getSnapshot().drafts).toHaveLength(before);
  });

  test("a draft from refs keeps only the refs it could read as its provenance", async () => {
    const device = deviceOf();
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await vi.waitFor(() => expect(model.sources.studio.getSnapshot().archiveMaterials?.length).toBe(1));
    const id = await model.createDraftFromRefs([`${BOB}~notes`, `${BOB}~secret`, "did:zu:evil~forged"]);
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === id)?.from).toEqual([`${BOB}~notes`]);
  });
});

describe("sending to several platforms", () => {
  const social =
    (platform: string, fail: boolean) =>
    async (call: string): Promise<ValueMap> => {
      if (call === "state")
        return {
          on: true,
          broken: false,
          authKind: "oauth",
          queued: 0,
          account: { id: `id-${platform}`, handle: `host_${platform}`, name: "Host" },
        };
      if (call === "publish") {
        if (fail) throw new Error("rate limited");
        return { items: [{ id: `${platform}-1`, url: `https://${platform}.example/p/1` }] };
      }
      return {};
    };

  test("says which accounts got it and which did not, and keeps the draft for the ones that failed", async () => {
    const device = deviceOf(true, { x: social("x", false), bsky: social("bsky", true) });
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await model.refreshConnections();
    const id = await model.createDraft("今晚见");
    const res = await model.publishDraft({ draftId: id });
    expect(res.results.map((r) => [r.platform, r.ok])).toEqual([
      ["x", true],
      ["bsky", false],
    ]);
    expect(res.results.find((r) => r.platform === "x")?.url).toBe("https://x.example/p/1");
    expect(res.results.find((r) => r.platform === "bsky")?.error).toContain("rate limited");
    expect(res.results.find((r) => r.platform === "bsky")?.label).toContain("host_bsky");
    const kept = model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
    expect(kept?.targets.map((t) => t.platform)).toEqual(["bsky"]);
  });

  test("reports every account as not sent while offline", async () => {
    const device = deviceOf(true, { x: social("x", false), bsky: social("bsky", false) });
    await device.settle();
    const model = drivePost(device.model<PostModel>("post"));
    await model.refreshConnections();
    const id = await model.createDraft("今晚见");
    device.online(false);
    const res = await model.publishDraft({ draftId: id });
    expect(res.results.every((r) => !r.ok)).toBe(true);
    expect(res.results).toHaveLength(2);
  });
});
