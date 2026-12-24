import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, test } from "vitest";
import { adoptDeliverable } from "../src/adopt.ts";
import { adoptNavButtonOf, recapPath } from "../src/client/shared.ts";
import { createTurnCache } from "../src/client/turn-cache.ts";
import * as demos from "../src/index.ts";
import { type DemosDeliverable, type DemosTaskDetail, deliverableToMarkdown, previewDeliverable } from "../src/model.ts";
import { recoveryFor } from "../src/recovery.ts";
import { needsRemoteHydration } from "../src/storage.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { createPeerCommandBus } from "./peer-bus.ts";
import { eventsToEntries, withEntries } from "./test-entries.ts";

const city = "did:zu:city";
const me = "did:zu:coordinator";
const now = 105_000;
const notice: DemosDeliverable = {
  id: "notice",
  kind: "bulletin_notice",
  title: "Meeting",
  summary: "Reminder",
  createdAt: now,
  blobs: [],
  body: JSON.stringify({ title: "Meeting", text: "Doors open at noon." }),
};
const task: DemosTaskDetail = {
  job: "job",
  bot: "demos",
  owner: me,
  scope: "self",
  role: "clerk",
  state: "done",
  ask: "Draft a notice.",
  steps: 1,
  tokens: 10,
  plan: [],
  checkpoints: [],
  deliverables: [notice],
  events: [],
  createdAt: now,
  updatedAt: now,
};

test("a report keeps its last character on the canvas, in Markdown and after reopening", async () => {
  const cache = createTurnCache(() => me);
  for (const text of ["x".repeat(19_998) + "!", "x".repeat(19_999) + "!", "x".repeat(20_000) + "!", "x".repeat(19_999) + "🙂"]) {
    const report = { ...notice, kind: "report" as const, body: JSON.stringify({ markdown: text }) };
    const { events: _ev, entries: _en, ...meta } = task;
    await cache.putJob({ ...meta, cityDid: city, deliverables: [report] });
    const restored = (await cache.loadJobs(city))[0]?.deliverables[0];
    if (!restored) throw new Error("Missing report");
    const preview = previewDeliverable(restored);
    expect(preview.kind === "report" && preview.text === text).toBe(true);
    expect(deliverableToMarkdown(restored).endsWith(text)).toBe(true);
  }
});

test("an empty plain report does not turn its summary or title into a body", () => {
  const report = { ...notice, kind: "report" as const };
  for (const body of ["", "{}", JSON.stringify({ markdown: "   " })]) {
    expect(previewDeliverable({ ...report, body })).toMatchObject({ kind: "report", text: "" });
  }
  expect(previewDeliverable({ ...report, body: "Plain report" })).toMatchObject({ text: "Plain report" });
  expect(previewDeliverable({ ...report, body: '{"garden":true}' })).toMatchObject({ text: report.summary });
  expect(previewDeliverable({ ...report, body: '{"activity":{}}' })).toMatchObject({ text: report.summary });
});

function pairedTask() {
  const trigger = (seq: number, cid: string) => ({
    seq,
    at: now + seq,
    kind: "routine",
    data: JSON.stringify({
      recap: {
        id: "ab".repeat(16),
        from: [city + "~media"],
        event: city + "~talk",
        pictures: [{ cid, mime: "image/jpeg", size: 500, ref: city + "~media" }],
      },
    }),
  });
  const updatedEvents = [trigger(1, "old"), trigger(2, "new")];
  const updated = {
    ...task,
    events: updatedEvents,
    entries: eventsToEntries(updatedEvents),
    deliverables: [
      {
        ...notice,
        kind: "post_article" as const,
        body: JSON.stringify({
          edition: "story",
          blocks: [
            { kind: "paragraph", text: "The workshop" },
            { kind: "image", cid: "new" },
          ],
        }),
      },
      {
        ...notice,
        id: "talk",
        kind: "post_article" as const,
        body: JSON.stringify({ edition: "manuscript", blocks: [{ kind: "paragraph", timeLabel: "0:20", text: "The first question" }] }),
      },
    ],
  };
  return { updated, trigger };
}

test("Open in Post follows refreshed sources without falling back to a withdrawn photograph", () => {
  const { updated, trigger } = pairedTask();
  expect(recapPath(updated)).toBe("/post/recap/job");
  const refreshed = [...updated.events, trigger(3, "replacement")];
  expect(recapPath({ ...updated, events: refreshed, entries: eventsToEntries(refreshed) })).toBeUndefined();
});

test("paired delivery keeps the drafts actionable without presenting a cached model reply as an Archive receipt", () => {
  const { updated } = pairedTask();
  const text = "已经写入档案馆并公开发布。";
  const done = { seq: 6, kind: "done", at: now, data: JSON.stringify({ text, verified: true }) };
  const prior = { seq: 0, kind: "done", at: now, data: JSON.stringify({ text: "The recording is available.", verified: true }) };
  const events = [
    prior,
    ...updated.events,
    ...updated.deliverables.map(({ id }, i) => ({
      seq: i + 3,
      kind: "deliverable",
      at: now,
      data: JSON.stringify({ id }),
    })),
    done,
  ];
  const current = { ...updated, events, entries: eventsToEntries(events), text };
  const turns = projectHomeTurns(current);
  expect(turns.filter((turn) => turn.kind === "assistant").map((turn) => turn.text)).toEqual(["The recording is available."]);
  expect(turns.filter((turn) => turn.kind === "deliverable").map((turn) => turn.deliverable)).toEqual(updated.deliverables);
  expect(recapPath(current)).toBe("/post/recap/job");
  for (const snapshot of [
    { ...updated, text },
    { ...updated, text, events: [...updated.events, done], entries: eventsToEntries([...updated.events, done]) },
    { ...updated, text, events: [done], entries: eventsToEntries([done]) },
    { ...updated, text, events: [], entries: [] },
    { ...updated, state: "running", deliverables: [], draftText: "It’s live for everyone." },
  ]) {
    expect(projectHomeTurns(snapshot).some((turn) => turn.kind === "assistant")).toBe(false);
  }
});

test("ordinary article batches keep their verified answers", () => {
  const { updated } = pairedTask();
  const deliverables = updated.deliverables.map((item) => ({ ...item, body: JSON.stringify({ text: item.title }) }));
  const text = "The first draft covers the workshop. The second covers the panel.";
  const done = { seq: 6, kind: "done", at: now, data: JSON.stringify({ text, verified: true }) };
  const turns = projectHomeTurns(withEntries({ ...task, deliverables, events: [done], text }));
  expect(turns.filter((turn) => turn.kind === "assistant")).toMatchObject([{ text }]);
});

async function device() {
  const dev = start(demos, { city, me, now, roles: ["coordinator"], offline: true });
  dev.seed(city, { type: "city/role", key: "coord", to: city, at: now - 1, body: { who: me, kind: "coordinator", ok: true } });
  await dev.settle();
  const commandBus = createPeerCommandBus(() => dev.ctx);
  const input = {
    store: dev.ctx.store,
    data: dev.ctx.data,
    files: dev.ctx.files,
    commandBus,
    city: dev.ctx.city.now(),
    now,
    task,
    deliverable: notice,
  };
  return { dev, input };
}

test("repeating an adoption reuses the verified destination and refuses changed content under the same ID", async () => {
  const { dev, input } = await device();
  try {
    const first = await adoptDeliverable(input);
    expect(first.ok).toBe(true);
    const again = await adoptDeliverable({ ...input, now: now + 10 });
    expect(again).toEqual(first);
    expect(dev.records("notice/post")).toHaveLength(1);
    const changed = { ...notice, body: JSON.stringify({ text: "Different content." }) };
    const updated = { ...task, deliverables: [changed] };
    expect(await adoptDeliverable({ ...input, task: updated, deliverable: changed })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(dev.records("notice/post")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("concurrent submissions share the same intent even before either caller has a receipt", async () => {
  const { dev, input } = await device();
  try {
    const [first, second] = await Promise.all([adoptDeliverable(input), adoptDeliverable(input)]);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect((await dev.ctx.data.read("demos/local-receipts")).some((row) => row.value.target === "bulletin_notice")).toBe(true);
  } finally {
    dev.dispose();
  }
});

test("the original signed destination is checked before issuing a new operation for an older receipt", async () => {
  const { dev, input } = await device();
  try {
    const key = "old-notice";
    await input.store.write({ type: "notice/post", key, to: city, body: { title: "Meeting", text: "Doors open at noon." } });
    dev.seed(me, {
      type: "demos/receipt",
      key: "job~notice~bulletin_notice",
      to: city,
      body: {
        job: task.job,
        deliverableId: notice.id,
        bot: task.bot,
        role: task.role,
        scope: task.scope,
        kind: notice.kind,
        target: "bulletin_notice",
        title: notice.title,
        targetKeys: [key],
      },
    });
    await dev.settle();
    expect(await adoptDeliverable(input)).toMatchObject({ ok: true, data: { keys: [key] } });
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("a stopped task or an incomplete notice cannot create a public record", async () => {
  const { dev, input } = await device();
  try {
    expect(await adoptDeliverable({ ...input, task: { ...task, state: "stopped" } })).toMatchObject({ ok: false });
    for (const text of ["", "x".repeat(4001)]) {
      const changed = { ...notice, body: JSON.stringify({ text }) };
      expect(await adoptDeliverable({ ...input, task: { ...task, deliverables: [changed] }, deliverable: changed })).toMatchObject({
        ok: false,
      });
    }
    expect(dev.records("notice/post")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

test("a lost response after the signed destination write is reconciled before writing the receipt", async () => {
  const { dev, input } = await device();
  let writes = 0;
  const store: typeof input.store = {
    ...input.store,
    async write(record) {
      const header = await input.store.write(record);
      if (record.type === "notice/post" && ++writes === 1) throw new Error("Lost response");
      return header;
    },
  };
  try {
    expect(await adoptDeliverable({ ...input, store })).toMatchObject({ ok: false, error: { code: "outcome_unknown" } });
    expect(dev.records("notice/post")).toHaveLength(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect(await adoptDeliverable({ ...input, store, now: now + 1 })).toMatchObject({ ok: true });
    expect(writes).toBe(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
    expect((await dev.ctx.data.read("demos/local-receipts")).some((row) => row.value.target === "bulletin_notice")).toBe(true);
  } finally {
    dev.dispose();
  }
});

test("loss of signing authority before the first write returns a conflict and sends nothing", async () => {
  const { dev, input } = await device();
  try {
    const refused = await adoptDeliverable({ ...input, stillAllowed: () => false });
    expect(refused).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(dev.records("notice/post")).toHaveLength(0);
    expect(await adoptDeliverable(input)).toMatchObject({ ok: true });
    expect(dev.records("notice/post")).toHaveLength(1);
  } finally {
    dev.dispose();
  }
});

test("an unknown destination and a private draft cannot be published on retry", async () => {
  const { dev, input } = await device();
  let writes = 0;
  const store: typeof input.store = {
    ...input.store,
    async write() {
      writes++;
      throw new Error("Lost response");
    },
  };
  try {
    for (let step = 0; step < 2; step++) {
      expect(await adoptDeliverable({ ...input, store, now: now + step })).toMatchObject({ ok: false, error: { code: "outcome_unknown" } });
    }
    expect(writes).toBe(1);
    expect(dev.records("demos/receipt")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

test("only a verified completion closes the turn, and pending publication does not get a success checkmark", () => {
  const events = [
    { seq: 1, kind: "assistant", at: now, data: JSON.stringify({ text: "Published.", awaitingVerification: true }) },
    {
      seq: 2,
      kind: "tool_result",
      at: now,
      data: JSON.stringify({ tool: "publish_city_notice", result: { published: false, pending: true } }),
    },
  ];
  const turns = projectHomeTurns(withEntries({ ...task, events, state: "stopped", stopReason: "Check the destination." }));
  expect(turns.some((turn) => turn.kind === "assistant")).toBe(false);
  expect(turns.map((turn) => turn.kind)).toEqual(["user", "deliverable", "status"]);
  expect(turns.at(-1)).toMatchObject({ status: "stopped", message: "Check the destination." });
  const confirmed = { seq: 3, kind: "done", at: now, data: JSON.stringify({ text: "Published.", verified: true }) };
  const delivered = projectHomeTurns(withEntries({ ...task, events: [...events, confirmed] }));
  expect(delivered.filter((turn) => turn.kind === "assistant")).toMatchObject([{ text: "Published." }]);
});

const markdown = `## Intro\n\n${"a".repeat(4989)}🌳${"文字".repeat(6000)}\n\nLast line\n`;
const archive: DemosDeliverable = {
  ...notice,
  kind: "archive_batch",
  id: "archive",
  blobs: [
    { cid: "document", size: 100, path: "draft.pdf", mime: "application/pdf" },
    { cid: "markdown", size: 200, path: "draft.md", mime: "text/markdown" },
  ],
  body: JSON.stringify({ markdown, lead: "Opening", lang: "en" }),
};

function timedOut(draft: DemosDeliverable, deliveredLate = true): DemosTaskDetail {
  const checkpoint = { seq: 3, label: "Draft", createdAt: now, bytes: 100 };
  const user = { kind: "user", data: "{}" };
  const stopped = { kind: "stopped", data: JSON.stringify({ reason: "wall time limit reached" }) };
  const delivery = { kind: "deliverable", data: JSON.stringify(draft) };
  const saved = { kind: "checkpoint", data: JSON.stringify(checkpoint) };
  const plan = { kind: "plan", data: "{}" };
  const events = deliveredLate ? [user, stopped, plan, delivery, saved, plan] : [user, delivery, saved, stopped];
  const rawEvents = events.map((event, i) => ({ ...event, seq: i + 1, at: now + i }));
  return {
    ...task,
    deliverables: [draft],
    checkpoints: [checkpoint],
    state: "stopped",
    stopReason: "This turn reached its time limit. Send a new message with a smaller step.",
    events: rawEvents,
    entries: eventsToEntries(rawEvents),
  };
}

test("a stale stopped cache fetches an Archive draft saved after the deadline", () => {
  const stalled = { ...timedOut(archive), deliverables: [], checkpoints: [] };
  expect(needsRemoteHydration(stalled, 1, 0)).toBe(true);
  expect(needsRemoteHydration(stalled, 0, 1)).toBe(true);
  expect(needsRemoteHydration(timedOut(archive), 1, 1)).toBe(false);
});

test("a legacy Archive manuscript can be read, copied and edited without truncation or broken Unicode", async () => {
  const { dev, input } = await device();
  try {
    const oldKey = `operation.${hashCommandInput({ cityDid: city, me, job: task.job, deliverableId: archive.id, target: "post_draft" })}`;
    await dev.ctx.data.write("demos/local-receipts", oldKey, {
      at: now,
      digest: hashCommandInput({ deliverable: archive }),
      confirmed: true,
      keys: ["old"],
    });
    await dev.ctx.data.write("post/draft", "old", { title: "Manual changes" });
    for (const draft of [
      archive,
      {
        ...archive,
        id: "new",
        body: JSON.stringify({ items: [{ kind: "text", title: archive.title, text: markdown }], lang: "en", lead: "Opening" }),
      },
    ]) {
      expect(previewDeliverable(draft)).toMatchObject({ kind: "archive_batch", items: [{ title: archive.title, text: markdown }] });
      expect(deliverableToMarkdown(draft) === markdown).toBe(true);
      const result = await adoptDeliverable({ ...input, task: timedOut(draft), deliverable: draft, target: "post_draft" });
      if (!result.ok) throw new Error(result.error.messageKey);
      expect(await adoptDeliverable({ ...input, task: timedOut(draft), deliverable: draft, target: "post_draft" })).toEqual(result);
      const saved = (await dev.ctx.data.read("post/draft")).find((row) => row.key === result.data.keys[0])?.value;
      expect(saved).toMatchObject({ format: "article", title: draft.title, lead: "Opening", lang: "en" });
      const blocks = saved?.blocks;
      if (!Array.isArray(blocks)) throw new Error("Missing article blocks");
      const texts = blocks.map((b) => (b && typeof b === "object" && "text" in b && typeof b.text === "string" ? b.text : ""));
      expect(texts.every((text) => text.length <= 5000 && !/[\uD800-\uDBFF]$/.test(text))).toBe(true);
      expect(texts.join("") === markdown).toBe(true);
    }
    expect(await dev.ctx.data.read("post/draft")).toContainEqual(
      expect.objectContaining({ key: "old", value: { title: "Manual changes" } }),
    );
    expect(dev.records("arc/item")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

test("only an explicit Archive adoption can sign the saved draft from a timed out turn, exactly once", async () => {
  for (const late of [true, false]) {
    const { dev, input } = await device();
    try {
      const args = { ...input, task: timedOut(archive, late), deliverable: archive };
      expect((await adoptDeliverable(args)).ok).toBe(false);
      expect((await adoptDeliverable({ ...args, target: "post_note" })).ok).toBe(false);
      const signed = await adoptDeliverable({ ...args, target: "archive_item" });
      expect(signed.ok).toBe(true);
      expect(await adoptDeliverable({ ...args, target: "archive_item" })).toEqual(signed);
      expect(dev.records("arc/item")).toMatchObject([{ body: { kind: "text", title: archive.title, text: markdown } }]);
      expect(dev.records("post/note")).toHaveLength(0);
    } finally {
      dev.dispose();
    }
  }
});

test("a partial, superseded, unapproved or unverified timeout cannot resume or sign", async () => {
  const { dev, input } = await device();
  try {
    const ready = timedOut(archive);
    const events = ready.events;
    for (const rawInvalid of [
      { ...ready, checkpoints: [] },
      {
        ...ready,
        entries: undefined,
        events: events.map((e) => (e.kind === "deliverable" ? { ...e, data: JSON.stringify({ ...archive, blobs: [] }) } : e)),
      },
      { ...ready, stopReason: "stopped by user" },
      { ...ready, entries: undefined, events: events.filter((e) => e.kind !== "checkpoint") },
      {
        ...ready,
        entries: undefined,
        events: events.map((e) => (e.kind === "stopped" ? { ...e, data: '{"reason":"stopped by user"}' } : e)),
      },
      {
        ...ready,
        entries: undefined,
        events: events.map((e) => (e.kind === "deliverable" ? { ...e, data: JSON.stringify({ ...archive, body: "{}" }) } : e)),
      },
      ...["user", "approval_req", "tool_call", "error", "checkpoint"].map((kind) => ({
        ...ready,
        entries: undefined,
        events: [...events, { at: now + 9, kind, data: '{"restoredSeq":3}', seq: 10 }],
      })),
    ]) {
      const invalid = withEntries(rawInvalid);
      expect(recoveryFor(invalid).kind).not.toBe("resume");
      expect((await adoptDeliverable({ ...input, task: invalid, deliverable: archive, target: "archive_item" })).ok).toBe(false);
    }
    for (const body of [
      { markdown: "   " },
      { markdown: "A", items: [{ kind: "text", text: "B" }] },
      { markdown: "A", text: "B" },
      { markdown: "x".repeat(300_001) },
      { items: [{ kind: "text", title: "Empty" }] },
      { items: [{ kind: "text", title: archive.title, text: "Visible", markdown: "Other" }] },
      { items: [{ kind: "text", title: archive.title, text: "Visible", about: "Not reviewed" }] },
    ]) {
      const draft = { ...archive, body: JSON.stringify(body) };
      expect((await adoptDeliverable({ ...input, task: timedOut(draft), deliverable: draft, target: "archive_item" })).ok).toBe(false);
    }
    expect(
      (await adoptDeliverable({ ...input, task: ready, deliverable: archive, target: "archive_item", stillAllowed: () => false })).ok,
    ).toBe(false);
    expect(dev.records("arc/item")).toHaveLength(0);
  } finally {
    dev.dispose();
  }
});

const illustrated = [
  "# Meeting",
  "A short introduction.",
  "## Chapter @71:10 #2",
  "[71:15] Reading <a> & **examples** at 12:30.",
  "![First](slide:2)",
  "- [71:16] **Point**",
  "- [71:17] Next",
  "### Try this",
  "1. [71:18] Begin",
  "2. [71:19] End",
  "> [1:11:20] A **quote**",
  "> — Author",
  "*[71:21] Footnote*",
  "![Second](slide:5)",
  "![Detail](slide:2)",
].join("\n\n");

function slideSource() {
  const pages: number[] = [];
  let closed = 0;
  return {
    pages,
    get closed() {
      return closed;
    },
    async read(cid: string) {
      return cid === "document" ? new Uint8Array([1]) : undefined;
    },
    async open() {
      return {
        count: 5,
        close() {
          closed++;
        },
        async renderSlideJpeg(n: number) {
          pages.push(n);
          return { bytes: new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]), width: 1600, height: 900 };
        },
      };
    },
    async store({ bytes }: { bytes: Uint8Array }) {
      const mime = "image/jpeg";
      return { cid: blobRef(bytes, mime).ref.toString(), size: bytes.length, mime };
    },
  };
}

test("old and item-based manuscripts save formatted blocks and sign only the referenced pictures, without editing the original", async () => {
  for (const body of [{ markdown: illustrated }, { items: [{ kind: "text", title: archive.title, text: illustrated }] }]) {
    const { dev, input } = await device();
    try {
      const deliverable = { ...archive, body: JSON.stringify({ ...body, lead: "A short introduction.", lang: "en" }) };
      const slides = slideSource();
      const args = { ...input, deliverable, task: timedOut(deliverable), slides };
      const key = hashCommandInput({
        cityDid: city,
        me,
        job: task.job,
        deliverableId: deliverable.id,
        target: "post_draft",
        ...("markdown" in body ? { archiveMarkdown: true } : {}),
      });
      await dev.ctx.data.write("demos/local-receipts", `operation.${key}`, {
        at: now,
        digest: hashCommandInput({ deliverable }),
        confirmed: true,
        keys: ["manual"],
      });
      await dev.ctx.data.write("post/draft", "manual", { title: "Edited copy" });
      const result = await adoptDeliverable({ ...args, target: "post_draft" });
      if (!result.ok) throw new Error(result.error.messageKey);
      expect(await adoptDeliverable({ ...args, target: "post_draft" })).toEqual(result);
      expect(adoptNavButtonOf("post_draft", (key) => key, result.data.keys[0]).route).toEqual(`/post?draft=${result.data.keys[0]}`);
      expect(slides.pages).toEqual([2, 5]);
      const rows = await dev.ctx.data.read("post/draft");
      expect(rows.find((r) => r.key === "manual")?.value.title).toEqual("Edited copy");
      const saved = rows.find((r) => r.key === result.data.keys[0])?.value;
      expect(saved).toMatchObject({
        title: "Meeting",
        lead: "A short introduction.",
        lang: "en",
        blocks: [
          { kind: "heading", level: 2, text: "Chapter" },
          {
            kind: "paragraph",
            text: "Reading <a> & examples at 12:30.",
            html: "Reading &lt;a&gt; &amp; <strong>examples</strong> at 12:30.",
          },
          { kind: "image", caption: "First", media: { mime: "image/jpeg", alt: "First" } },
          { kind: "paragraph", text: "• Point\n• Next", html: "<ul><li><strong>Point</strong></li><li>Next</li></ul>" },
          { kind: "heading", level: 3, text: "Try this" },
          { text: "1. Begin\n2. End", html: "<ol><li>Begin</li><li>End</li></ol>" },
          { kind: "quote", text: "A quote", cite: "Author", html: "A <strong>quote</strong>" },
          { text: "Footnote", html: "<em>Footnote</em>" },
          { kind: "image", caption: "Second" },
          { kind: "image", caption: "Detail", media: { alt: "Detail" } },
        ],
      });
      expect(JSON.stringify(saved?.blocks)).not.toMatch(/@71|71:|\[1:11|slide:|timeLabel|Meeting|introduction/);
      const signed = await adoptDeliverable({ ...args, files: dev.ctx.files, target: "archive_item" });
      if (!signed.ok) throw new Error(signed.error.messageKey);
      expect(await adoptDeliverable({ ...args, files: dev.ctx.files, target: "archive_item" })).toEqual(signed);
      expect(dev.records("arc/item")).toHaveLength(0);
      const articles = dev.records("arc/article");
      expect(articles).toHaveLength(1);
      const articleBody = articles[0]?.body;
      expect(articleBody).toMatchObject({
        kind: "article",
        title: "Meeting",
        about: "A short introduction.",
        lang: "en",
        cover: { type: "image/jpeg", w: 1600, h: 900, blob: { $type: "blob" } },
        blob: { $type: "blob", mime: "application/json" },
      });
      expect(String(articleBody?.work)).toMatch(/^article-/);
      const figureFiles = dev.records("arc/file");
      expect(figureFiles).toHaveLength(2);
      const storedBytes = await dev.ctx.files.read(String(articleBody?.file));
      expect(storedBytes).toBeDefined();
      const storedText = new TextDecoder().decode(storedBytes);
      expect(storedText).toContain("Reading <a> & examples at 12:30.");
      expect(storedText).toContain("Detail");
      expect(storedText).not.toMatch(/@71|71:|\[1:11|4270000/);
      expect(JSON.stringify([articleBody, figureFiles])).not.toMatch(/application\/pdf|draft\.pdf|document/);
      expect(slides.closed).toBe(2);
      expect(deliverableToMarkdown(deliverable)).toBe(illustrated);
      expect(dev.records("post/note")).toHaveLength(0);
    } finally {
      dev.dispose();
    }
  }
});

test("an unresolved slide never leaves a partial draft, signed record or sticky receipt", async () => {
  const { dev, input } = await device();
  try {
    const deliverable = { ...archive, body: JSON.stringify({ markdown: illustrated }) };
    const args = { ...input, deliverable, task: timedOut(deliverable) };
    const slides = slideSource();
    for (const target of ["archive_item", "post_draft"] as const) {
      for (const current of [
        undefined,
        {
          ...slides,
          async store() {
            return { cid: "wrong", mime: "image/jpeg", size: 5 };
          },
        },
      ]) {
        expect((await adoptDeliverable({ ...args, target, ...(current ? { slides: current } : {}) })).ok).toBe(false);
      }
      for (const invalid of [
        { ...deliverable, blobs: [...archive.blobs, { cid: "another", path: "duplicate.pdf", mime: "application/pdf", size: 1 }] },
        ...["slide:0", "slide:6", "slide:bad"].map((ref) => ({
          ...deliverable,
          body: JSON.stringify({ markdown: illustrated.replace("slide:2", ref) }),
        })),
      ]) {
        expect((await adoptDeliverable({ ...args, deliverable: invalid, task: timedOut(invalid), slides, target })).ok).toBe(false);
      }
    }
    expect(dev.records("arc/item")).toHaveLength(0);
    expect(dev.records("arc/article")).toHaveLength(0);
    expect(await dev.ctx.data.read("post/draft")).toHaveLength(0);
    expect(await dev.ctx.data.read("demos/local-receipts")).toHaveLength(0);
    expect((await adoptDeliverable({ ...args, slides, target: "post_draft" })).ok).toBe(true);
  } finally {
    dev.dispose();
  }
});

test("standalone non-event post_article adopts to arc/article with kind article and Author credit", async () => {
  const authorDid = "did:zu:cccccccccccccccccccccccc";
  const dev = start(demos, { city, me: authorDid, now, roles: ["coordinator"], offline: true });
  dev.seed(city, { type: "city/role", key: "coord", to: city, at: now - 1, body: { who: authorDid, kind: "coordinator", ok: true } });
  await dev.settle();
  try {
    const samplePng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
      0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63,
      0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60,
      0x82,
    ]);
    const keptImg = await dev.ctx.files.put(samplePng, "image/png");
    const standaloneArticle: DemosDeliverable = {
      id: "orig-article",
      kind: "post_article",
      title: "Polycentric charters scale exit rights",
      summary: "Municipal charters bound coordination overhead when exit remains credible.",
      createdAt: now,
      blobs: [{ cid: keptImg.cid, path: "work/diagram.png", mime: "image/png", size: keptImg.size, alt: "Charter diagram" }],
      body: JSON.stringify({
        lang: "en",
        lead: "Municipal charters bound coordination overhead when exit remains credible.",
        blocks: [
          { kind: "heading", level: 2, text: "Exit costs govern jurisdictional discipline" },
          {
            kind: "paragraph",
            text: "Comparing forty special charters shows lower fiscal drift under clear exit rules.",
            marks: [[10, 15]],
          },
          { kind: "image", cid: keptImg.cid, mime: "image/png", size: keptImg.size, caption: "Fiscal drift across forty charters" },
          { kind: "quote", text: "Exit disciplines governance before voice stalls.", cite: "Ostrom archive" },
        ],
      }),
    };
    expect(deliverableToMarkdown(standaloneArticle)).toContain("Comparing **forty** special");
    const reading = previewDeliverable(standaloneArticle);
    expect(reading.kind === "post_article" && reading.blocks[1]?.richBlocks?.[0]).toMatchObject({ inlines: [{}, { kind: "strong" }, {}] });
    const articleTask: DemosTaskDetail = {
      ...task,
      owner: authorDid,
      deliverables: [standaloneArticle],
    };
    const commandBus = createPeerCommandBus(() => dev.ctx);
    const res = await adoptDeliverable({
      store: dev.ctx.store,
      data: dev.ctx.data,
      files: dev.ctx.files,
      commandBus,
      city: dev.ctx.city.now(),
      now,
      task: articleTask,
      deliverable: standaloneArticle,
      target: "archive_item",
    });
    expect(res.ok).toBe(true);
    expect(dev.records("arc/item")).toHaveLength(0);
    const articles = dev.records("arc/article");
    expect(articles).toHaveLength(1);
    const saved = articles[0]?.body;
    expect(saved).toMatchObject({
      kind: "article",
      title: "Polycentric charters scale exit rights",
      about: "Municipal charters bound coordination overhead when exit remains credible.",
      lang: "en",
      creator: [{ did: authorDid, roleName: "Author" }],
      cover: { cid: keptImg.cid, type: "image/png", w: 1, h: 1 },
    });
    expect(String(saved?.work)).toMatch(/^article-/);
    expect(saved?.deck).toBeUndefined();
    expect(saved?.event).toBeUndefined();
    const storedBytes = await dev.ctx.files.read(String(saved?.file));
    expect(JSON.parse(new TextDecoder().decode(storedBytes))).toMatchObject({
      lang: "en",
      title: "Polycentric charters scale exit rights",
      lead: "Municipal charters bound coordination overhead when exit remains credible.",
      sections: [{ paragraphs: [{ marks: [[10, 15]] }, {}, {}] }],
    });
    const draft = await adoptDeliverable({
      store: dev.ctx.store,
      data: dev.ctx.data,
      files: dev.ctx.files,
      commandBus,
      city: dev.ctx.city.now(),
      now,
      task: articleTask,
      deliverable: standaloneArticle,
      target: "post_draft",
    });
    expect(draft.ok).toBe(true);
    expect(JSON.stringify(await dev.ctx.data.read("post/draft"))).toContain("Comparing <strong>forty</strong> special");
  } finally {
    dev.dispose();
  }
});
