import { type FakeService, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { editKey, foldMemory, type MemoryEdit, memoryTerms, NoteIndex, PROFILE_MAX_CHARS } from "../src/personal-memory.ts";

const city = "did:zu:city";
const rosa = "did:zu:resident-rosa";

const edit = (entry: string, version: number, id: string, text: string, at: number, extra: Partial<MemoryEdit> = {}) => {
  const body: MemoryEdit = {
    entry,
    shelf: "profile",
    category: "general",
    text,
    autoAttach: true,
    version,
    updatedAt: at,
    edit: id,
    ...extra,
  };
  return { key: editKey(entry, version, id), body };
};

test("edits to different entries all survive, and two edits of one entry keep a winner and a visible copy", () => {
  const rows = [
    edit("x", 1, "a1", "Prefers oolong", 10),
    edit("y", 1, "b1", "Writes warmly", 10),
    edit("y", 2, "a2", "Writes warmly, short sentences", 20),
    edit("y", 2, "b2", "Writes warmly, with examples", 30),
  ];
  const forward = foldMemory(rows);
  const backward = foldMemory([...rows].reverse());
  expect(forward.doc).toEqual(backward.doc);
  expect(forward.doc.schemaVersion).toBe(1);
  expect(forward.doc.profileEntries.map((entry) => [entry.id, entry.version, entry.text])).toEqual([
    ["x", 1, "Prefers oolong"],
    ["y", 2, "Writes warmly, with examples"],
  ]);
  expect(forward.doc.conflicts).toEqual([
    { id: "y", edit: "a2", category: "general", text: "Writes warmly, short sentences", autoAttach: true, updatedAt: 20 },
  ]);
  expect(forward.keysOf.get("y")).toHaveLength(3);
  expect(foldMemory([edit("z", 3, "c", "same", 5), edit("z", 3, "d", "same", 5)]).doc.conflicts).toEqual([]);
});

test("Chinese is indexed by characters and pairs, English by words", () => {
  expect(memoryTerms("夜市 Night-Market 清迈")).toEqual(["夜", "夜市", "市", "night", "market", "清", "清迈", "迈"]);
});

interface Seen {
  readonly call: string;
  readonly args: ValueMap;
}

function residentAgent(seen: Seen[]): FakeService {
  return async (call, args) => {
    seen.push({ call, args });
    if (call === "start")
      return {
        job: `job_${seen.filter((s) => s.call === "start").length}`,
        state: "queued",
        bot: "self-default",
        owner: rosa,
        scope: "self",
      };
    if (call === "get") return { job: String(args.job), state: "done", steps: 1, tokens: 3, text: "Here is your draft.", events: [] };
    if (call === "item-list") {
      return {
        items: [
          { id: "wi_due", kind: "scheduled_notice", title: "Pay the co-op dues", state: "snoozed", remindAt: 1, version: 2, updatedAt: 1 },
          { id: "wi_later", kind: "scheduled_notice", title: "Book the hall", state: "snoozed", remindAt: 9e15, version: 1, updatedAt: 1 },
          { id: "wi_new", kind: "scheduled_notice", title: "Weekly digest", state: "new", version: 1, updatedAt: 1 },
        ],
      };
    }
    return {};
  };
}

async function resident(service?: FakeService) {
  const device = start(demos, { me: rosa, city, resident: true, ...(service ? { services: { agent: service } } : {}) });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  return { device, commands: model.commands, personal: () => model.sources.personal.getSnapshot() };
}

const must = <T>(out: { readonly ok: boolean; readonly data?: T; readonly error?: unknown }): T => {
  if (!out.ok) throw new Error(JSON.stringify(out.error));
  return out.data as T;
};

test("a resident's writing task carries general and writing entries, leaves the sensitive one out, and one click removes an entry", async () => {
  const seen: Seen[] = [];
  const app = await resident(residentAgent(seen));
  const general = must(
    await app.commands.personalRemember.run({ shelf: "profile", category: "general", text: "Call me Rosa; I live near Nimman" }),
  );
  const writing = must(
    await app.commands.personalRemember.run({ shelf: "profile", category: "writing", text: "Warm voice, short paragraphs" }),
  );
  const sensitive = must(
    await app.commands.personalRemember.run({ shelf: "profile", category: "personal-sensitive", text: "Takes insulin twice a day" }),
  );
  expect(sensitive.entry.autoAttach).toBe(false);
  must(await app.commands.personalRemember.run({ shelf: "profile", category: "events", text: "Prefers evening meetups" }));

  const preview = must(await app.commands.personalTurn.run({ category: "writing" }));
  expect(preview.attached.map((entry) => entry.id)).toEqual([general.entry.id, writing.entry.id]);

  must(await app.commands.personalAsk.run({ text: "Draft a note for the night market", category: "writing" }));
  const first = seen.find((s) => s.call === "start")?.args;
  expect(first).toMatchObject({ scope: "self", ask: "Draft a note for the night market" });
  expect(first?.ephemeralProfile).toBe("general:\n- Call me Rosa; I live near Nimman\nwriting:\n- Warm voice, short paragraphs");
  expect(String(first?.ephemeralProfile)).not.toContain("insulin");
  expect(String(first?.ephemeralProfile)).not.toContain("evening");
  expect(first?.ephemeralNotes).toBeUndefined();
  expect(app.personal().view).toMatchObject({ state: "done", text: "Here is your draft." });

  const removed = must(await app.commands.personalTurn.run({ detach: writing.entry.id }));
  expect(removed.attached.map((entry) => entry.id)).toEqual([general.entry.id]);
  must(await app.commands.personalAsk.run({ text: "Another one" }));
  const second = seen.filter((s) => s.call === "start")[1]?.args;
  expect(second?.ephemeralProfile).toBe("general:\n- Call me Rosa; I live near Nimman");
  expect(app.personal().removed).toEqual([]);
  expect(app.personal().attached.map((entry) => entry.id)).toEqual([general.entry.id, writing.entry.id]);

  const full = await app.commands.personalRemember.run({ shelf: "profile", category: "general", text: "x".repeat(PROFILE_MAX_CHARS) });
  expect(full).toMatchObject({ ok: false, error: { code: "invalid", field: "text" } });
  expect(must(await app.commands.personalMemory.run({})).hotChars).toBeLessThanOrEqual(PROFILE_MAX_CHARS);
  app.device.dispose();
});

test("a hundred cold notes are searched on the device in under 10 ms and one click attaches a hit to the next message", async () => {
  const seen: Seen[] = [];
  const app = await resident(residentAgent(seen));
  const topics = ["night market", "co-op dues", "temple fair", "river cleanup", "book club"];
  const zh = ["夜市摊位", "合作社会费", "寺庙庙会", "河道清理", "读书会"];
  for (let i = 0; i < 100; i++) {
    must(
      await app.commands.personalRemember.run({
        shelf: "note",
        category: "general",
        text: `Note ${i}: ${topics[i % 5]} ${zh[i % 5]} detail ${i * 7}`,
      }),
    );
  }
  must(
    await app.commands.personalRemember.run({ shelf: "note", category: "events", text: "Lantern parade route goes past 塔佩门 at 7pm" }),
  );
  const calls = seen.length;
  await app.commands.personalRecall.run({ query: "warmup" });
  const timed = (query: string) => {
    const at = performance.now();
    const hits = new NoteIndex(app.personal().notes).search(query);
    return { hits, ms: performance.now() - at };
  };
  const english = timed("lantern parade");
  const chinese = timed("塔佩门");
  expect(english.hits[0]?.note.text).toContain("Lantern parade");
  expect(chinese.hits[0]?.note.text).toContain("塔佩门");
  const recalled = must(await app.commands.personalRecall.run({ query: "河道清理" }));
  expect(recalled.hits.length).toBeGreaterThan(0);
  expect(recalled.hits.every((hit) => hit.note.text.includes("river cleanup"))).toBe(true);
  const at = performance.now();
  app.personal();
  for (const query of ["night market", "合作社", "book", "庙会"]) must(await app.commands.personalRecall.run({ query }));
  expect((performance.now() - at) / 4).toBeLessThan(10);
  expect(seen.length).toBe(calls);

  const note = english.hits[0]?.note;
  must(await app.commands.personalTurn.run({ attachNote: note?.id ?? "" }));
  must(await app.commands.personalAsk.run({ text: "When is the parade?" }));
  expect(seen.find((s) => s.call === "start")?.args.ephemeralNotes).toEqual([{ id: note?.id, text: note?.text }]);
  expect(app.personal().attachedNotes).toEqual([]);
  app.device.dispose();
});

test("opening the app shows the resident's own due reminders, and memory still answers with no host", async () => {
  const seen: Seen[] = [];
  const app = await resident(residentAgent(seen));
  const due = must(await app.commands.personalReminders.run({ sync: true }));
  expect(due.reminders.map((r) => r.id)).toEqual(["wi_due", "wi_new"]);
  expect(seen.find((s) => s.call === "item-list")?.args).toMatchObject({ scope: "self" });
  expect(must(await app.commands.personalReminders.run({})).reminders).toHaveLength(2);
  const first = must(await app.commands.personalReminders.run({ limit: 1 }));
  expect(first).toMatchObject({ reminders: [{ id: "wi_due" }], nextCursor: "wi_due" });
  const rest = must(await app.commands.personalReminders.run({ limit: 1, cursor: first.nextCursor ?? "" }));
  expect(rest.reminders.map((r) => r.id)).toEqual(["wi_new"]);
  expect(rest.nextCursor).toBeUndefined();
  app.device.dispose();

  const offline = await resident();
  must(await offline.commands.personalRemember.run({ shelf: "profile", category: "general", text: "Kept with no city" }));
  expect(must(await offline.commands.personalMemory.run({})).profile.map((e) => e.text)).toEqual(["Kept with no city"]);
  expect(await offline.commands.personalAsk.run({ text: "hi" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  offline.device.dispose();
});
