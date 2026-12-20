import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as spaces from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";

const me = "did:zu:member";
const other = "did:zu:other";
const manager = "did:zu:manager";
const city = "did:zu:city";
const now = Date.UTC(2026, 10, 17, 10);
const hour = 3_600_000;
const slot = { start: now + hour, end: now + 2 * hour };
const request = { ...slot, space: "hall", title: "Workshop" };

function setup() {
  const device = start(spaces, { city, me, residents: [me, other, manager], now, offline: true, hangHost: true });
  device.office("coordinator", [manager]);
  const commands = device.model<SpacesModel>("spaces").commands;
  for (const key of ["hall", "studio"]) {
    device.seed(manager, {
      type: "space/item",
      key,
      to: city,
      at: now - hour,
      body: { name: key, rule: "review", ...(key === "studio" ? { screenForm: "space-screen:studio" } : {}) },
    });
  }
  return { commands, device };
}

test("a pending request synchronized after opening the picker blocks only this person's overlapping submissions", async () => {
  const { device, commands } = setup();
  try {
    const before = await unwrapOutcome(commands.venueOptions.run({ id: "hall", ...slot }));
    expect(before.items[0]?.state).toBe("review");
    device.seed(me, { type: "space/hold", key: "remote", to: city, at: now - 50, body: request });
    await device.settle();
    for (const range of [slot, { ...slot, start: slot.start - 1, end: slot.start + 1 }, { start: slot.end - 1, end: slot.end + 1 }]) {
      expect(await commands.book.run({ ...request, ...range, title: "Edited title" })).toMatchObject({
        ok: false,
        error: { code: "conflict", retryable: false },
      });
    }
    expect(device.records("space/hold")).toHaveLength(1);
    expect(device.records("space/hold")[0]?.header.key).toBe("remote");
    expect(await commands.book.run({ ...request, start: slot.end, end: slot.end + hour })).toMatchObject({ ok: true });
    device.as(other, [], true);
    await device.settle();
    expect(await commands.book.run({ ...request, title: "Another group" })).toMatchObject({ ok: true, data: { standing: "wait" } });
    expect(device.records("space/hold")).toHaveLength(3);
  } finally {
    device.dispose();
  }
});

test("the write rechecks a stale first read before creating a screened hold or an answer", async () => {
  const { device, commands } = setup();
  const board = device.model<SpacesModel>("spaces").sources.board;
  try {
    await device.settle();
    const before = board.getSnapshot();
    const studio = { ...request, space: "studio" };
    device.seed(me, { type: "space/hold", key: "other-device", to: city, at: now - 50, body: { ...studio, screen: true } });
    await device.settle();
    const reads = vi.spyOn(board, "getSnapshot").mockReturnValueOnce(before);
    try {
      const result = await commands.book.run({ ...studio, answers: { topic: "Topic", background: "Background" } });
      expect(reads.mock.calls.length).toBeGreaterThan(1);
      expect(result).toMatchObject({ ok: false, error: { code: "conflict", retryable: false } });
      expect(device.records("space/hold")).toHaveLength(1);
      expect(device.records("form/entry")).toHaveLength(0);
    } finally {
      reads.mockRestore();
    }
  } finally {
    device.dispose();
  }
});

test("two simultaneous screened requests leave one hold and one answer, and a failed validation can be retried", async () => {
  const { device, commands } = setup();
  try {
    const studio = { ...request, space: "studio" };
    expect((await commands.book.run(studio)).ok).toBe(false);
    const answers = { topic: "Session", background: "Guest" };
    const results = await Promise.all([
      commands.book.run({ ...studio, answers }),
      commands.book.run({ ...studio, title: "Second submit", answers }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ error: { code: "conflict" } });
    await device.settle();
    expect(device.records("space/hold")).toHaveLength(1);
    expect(device.records("form/entry")).toHaveLength(1);
    expect(await commands.book.run({ ...studio, answers })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(device.records("form/entry")).toHaveLength(1);
    expect((await commands.book.run(request)).ok).toBe(true);
  } finally {
    device.dispose();
  }
});
