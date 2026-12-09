import { ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as live from "../src/index.ts";
import type { LiveModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 17, 19, 0);
const EVENT = ref(HOST, "talk");

function seedRoom(device: ReturnType<typeof start>): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "Local-First Salon", start: NOW - 3_600_000, end: NOW + 3_600_000, place: "Hall", about: "", live: true },
  });
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  device.seed(HOST, {
    type: "ev/seen",
    key: `talk~${GUEST}`,
    to: CITY,
    at: NOW - 3_600_000,
    body: { who: GUEST, event: EVENT, how: "manual" },
  });
  device.seed(GUEST, {
    type: "live/say",
    key: "q1",
    to: CITY,
    at: NOW - 60_000,
    body: { event: EVENT, text: "How do offline edits sync?" },
  });
}

describe("live headless commands", () => {
  test("cold-start offline list, show, and export succeed without UI subscription or host", async () => {
    const device = start(live, {
      me: HOST,
      roles: ["coordinator"],
      residents: [HOST, GUEST],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    seedRoom(device);

    const model = device.model<LiveModel>("live");
    const listed = await model.commands.list.run({});
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.events).toHaveLength(1);
    const code = listed.data.events[0]?.code ?? "";
    expect(code).not.toBe("");

    const shown = await model.commands.show.run({ event: code });
    expect(shown.ok).toBe(true);
    if (shown.ok) {
      expect(shown.data.event.id).toBe(EVENT);
      expect(shown.data.thoughts).toHaveLength(1);
      expect(shown.data.thoughts[0]?.text).toBe("How do offline edits sync?");
    }

    const exported = await model.commands.export.run({ event: code });
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      expect(exported.data.pack.says).toBe(1);
      expect(exported.data.pack.quotes[0]?.text).toBe("How do offline edits sync?");
    }
    device.dispose();
  });

  test("ask, lean, hide, restore, mark, unmark, and seal work by short code offline and return nextStep on errors", async () => {
    const device = start(live, {
      me: HOST,
      roles: ["coordinator"],
      residents: [HOST, GUEST],
      now: NOW,
      offline: true,
    });
    seedRoom(device);

    const model = device.model<LiveModel>("live");
    const listed = await model.commands.list.run({});
    const evCode = listed.ok ? (listed.data.events[0]?.code ?? "") : "";

    const posted = await model.commands.ask.run({ event: evCode, text: "Signatures verify locally.", named: true });
    expect(posted.ok).toBe(true);

    const shown = await model.commands.show.run({ event: evCode });
    expect(shown.ok).toBe(true);
    const guestThought = shown.ok ? shown.data.thoughts.find((t) => t.by === GUEST) : undefined;
    expect(guestThought).toBeDefined();
    const tCode = guestThought?.code ?? "";

    const leaned = await model.commands.lean.run({ event: evCode, thought: tCode, on: true });
    expect(leaned.ok).toBe(true);

    const marked = await model.commands.mark.run({ event: evCode, thought: tCode, as: "off" });
    expect(marked.ok).toBe(true);
    const unmarked = await model.commands.unmark.run({ event: evCode, thought: tCode });
    expect(unmarked.ok).toBe(true);

    const hidden = await model.commands.hide.run({ event: evCode, thought: tCode });
    expect(hidden.ok).toBe(true);
    const restored = await model.commands.restore.run({ event: evCode, thought: tCode });
    expect(restored.ok).toBe(true);

    const sealed = await model.commands.seal.run({ event: evCode, title: "Salon Notes", about: "Agreed on local-first." });
    expect(sealed.ok).toBe(true);
    if (sealed.ok) {
      expect(sealed.data.sealed).toBe(true);
      expect(sealed.data.title).toBe("Salon Notes");
    }

    const missing = await model.commands.show.run({ event: "missing-room" });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_found");
      expect(missing.error.nextStep).toContain("live.list");
    }

    device.as(GUEST, [], true);
    const deniedSeal = await model.commands.seal.run({ event: evCode, title: "Nope" });
    expect(deniedSeal.ok).toBe(false);
    if (!deniedSeal.ok) {
      expect(deniedSeal.error.code).toBe("forbidden");
      expect(deniedSeal.error.nextStep).toBeTruthy();
    }
    device.dispose();
  });

  test("live.list and live.show paginate via limit and cursor", async () => {
    const device = start(live, {
      me: HOST,
      roles: ["coordinator"],
      residents: [HOST, GUEST],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    seedRoom(device);
    for (const k of ["talk2", "talk3"]) {
      device.seed(HOST, {
        type: "ev/event",
        key: k,
        to: CITY,
        body: { title: `Salon ${k}`, start: NOW + 3_600_000, end: NOW + 7_200_000, place: "Hall", about: "", live: true },
      });
    }
    device.seed(GUEST, {
      type: "live/say",
      key: "q2",
      to: CITY,
      at: NOW - 50_000,
      body: { event: EVENT, text: "Second thought" },
    });
    device.seed(GUEST, {
      type: "live/say",
      key: "q3",
      to: CITY,
      at: NOW - 40_000,
      body: { event: EVENT, text: "Third thought" },
    });

    const model = device.model<LiveModel>("live");

    for (const spec of Object.values(model.commands)) {
      expect(spec.ret).toBeDefined();
    }

    const ls1 = await model.commands.list.run({ limit: 2 });
    expect(ls1.ok).toBe(true);
    if (!ls1.ok) return;
    expect(ls1.data.events).toHaveLength(2);
    expect(ls1.data.nextCursor).toBeTruthy();
    const ls2 = await model.commands.list.run({ limit: 2, cursor: ls1.data.nextCursor ?? "" });
    expect(ls2.ok).toBe(true);
    if (!ls2.ok) return;
    expect(ls2.data.events).toHaveLength(1);
    expect(ls2.data.nextCursor).toBeUndefined();

    const sh1 = await model.commands.show.run({ event: EVENT, limit: 2 });
    expect(sh1.ok).toBe(true);
    if (!sh1.ok) return;
    expect(sh1.data.thoughts).toHaveLength(2);
    expect(sh1.data.nextCursor).toBe("2");
    const sh2 = await model.commands.show.run({ event: EVENT, limit: 2, cursor: sh1.data.nextCursor ?? "" });
    expect(sh2.ok).toBe(true);
    if (!sh2.ok) return;
    expect(sh2.data.thoughts).toHaveLength(1);
    expect(sh2.data.nextCursor).toBeUndefined();

    device.dispose();
  });
});
