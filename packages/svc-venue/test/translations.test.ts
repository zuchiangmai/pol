import { ArchiveTranslations, Marks, readTranslation } from "@pol/app-kit/kinds";
import { describe, expect, test } from "vitest";
import { boardFixture } from "./board-fixture.ts";

describe("public replay caption work", () => {
  const reply = JSON.stringify({
    segs: [
      { t: 0, text: "River" },
      { t: 10000, text: "Blue" },
    ],
  });
  test("uses one source version for background and personal requests; verifies publication before reporting completion", async () => {
    const { board, m, h, offered, translateCalls } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    expect(item).toMatchObject({ lang: "th", href: m.href, complete: false });
    expect(offered).toContainEqual(item);
    expect(translateCalls).toEqual([]);
    expect(await port.request(m.href, "invalid")).toBeUndefined();
    expect(await port.request(`/archive/c/room/b/${m.href.split("/").at(-1)}`, "th")).toEqual(item);
    expect(await port.step(item, [], () => true)).toMatchObject({ kind: "next", prompt: expect.stringContaining("river sensors") });
    expect(await port.step(item, [reply], () => false)).toEqual({ kind: "blocked" });
    expect(await port.step(item, [reply.replace("10000", "0")], () => true)).toEqual({ kind: "blocked" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(0);
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "done" });
    expect(await port.request(m.href, "th")).toEqual({ ...item, complete: true });
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "done" });
    const rows = h.listCityRecords(ArchiveTranslations.type);
    expect(rows).toHaveLength(1);
    const bytes = await h.readBlob(String(rows[0]?.body.file));
    expect(bytes && readTranslation(bytes)).toMatchObject({
      lang: "th",
      segs: [
        { t: 0, text: "River", of: "The river sensors record hourly readings." },
        { t: 10000, text: "Blue" },
      ],
    });
    expect(translateCalls).toEqual([]);
  });
  test("blocks a removed source and keeps exclusive handoff during a workflow restart", async () => {
    const { board, m, h, release, translateCalls } = await boardFixture(true);
    const port = board.translations;
    const item = await port.request(m.href, "th");
    if (!item) throw new Error("Missing public translation");
    release?.();
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "blocked" });
    await h.engine.flushTimers();
    port.manage(() => false);
    await h.engine.settled();
    expect(translateCalls).toEqual([]);
    await h.deliver(h.speaker, Marks.type, `${h.speaker.did}~tape-recording`, { to: "mine" });
    expect(await port.request(m.href, "th")).toBeUndefined();
    expect(await port.step(item, [reply], () => true)).toEqual({ kind: "blocked" });
    expect(h.listCityRecords(ArchiveTranslations.type)).toHaveLength(0);
  });
});
