import { cell, compileManuscript, derive, recapBlockId } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { projectChat, selectedDraft } from "../src/chat.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const me = "did:zu:reviewer";
const city = "did:zu:city";
const now = 1_000_000;
const event = `${city}~event`;
const slides = `${city}~slides`;
const photo = `${city}~stage`;
const audio = `${city}~take`;
const source = {
  id: "ab".repeat(16),
  event,
  from: [audio, slides, photo],
  durationMs: 90_000,
  presentation: "deck-cid",
  slideCount: 5,
  transcript: "caption-cid",
  audio: "part-2",
  recordingParts: [
    { cid: "part-1", offset: 0 },
    { cid: "part-2", offset: 50000 },
  ],
  parts: [{ cid: "part-2", mime: "audio/wav", offset: 50_000 }],
  reviewOnly: true,
  pictures: [
    { ref: photo, cid: "photo", mime: "image/jpeg", size: 55 },
    { ref: slides, cid: "slide", mime: "image/png", size: 33, slide: 3 },
  ],
};
const item = (edition: string, blocks: readonly object[]) => ({
  id: edition,
  kind: "post_article",
  title: edition === "story" ? "How clocks drift" : "Recording",
  summary: "Summary",
  createdAt: now - 1,
  body: JSON.stringify({ edition, lead: "An experiment.", blocks }),
});
const story = item("story", [
  { kind: "image", cid: "photo", cover: true, caption: "A stage" },
  { kind: "heading", text: "Measuring time", timeLabel: "0:24", slide: 2 },
  { kind: "paragraph", text: "Light and darkness." },
  { kind: "image", cid: "slide", caption: "A real chart", slide: 3 },
  { kind: "quote", timeLabel: "0:47", text: "One more day." },
]);
const manuscript = item("manuscript", [{ kind: "paragraph", text: "Good morning", timeLabel: "0:02" }]);
const deliverables = [manuscript, story];
const request = { job: "demo-job", deliverableId: "story", lang: "en" };
const remote = {
  job: request.job,
  bot: "content",
  owner: me,
  role: "editor",
  profile: "writing",
  tainted: false,
  state: "done",
  steps: 2,
  tokens: 123,
  deliverables,
  events: [
    { seq: 1, at: now - 5, kind: "routine", data: JSON.stringify({ manual: true, recap: source }) },
    { seq: 2, at: now - 1, kind: "done", data: JSON.stringify({ verified: true }) },
  ],
};
const code = "c".repeat(10);
const archived = {
  id: code.padEnd(64, "a"),
  code,
  channelId: recapBlockId(event),
  created: true,
  articleCreated: true,
  pending: false,
  lang: "en",
  sections: 1,
  href: `/archive/b/${code}?article=en`,
};
async function setup(plugins?: string[], initial = remote) {
  const calls: { app: string; command: string; args: Readonly<Record<string, unknown>>; confirmed: boolean; cached: boolean }[] = [];
  let current: typeof remote | undefined = initial;
  const device = start(demos, {
    city,
    me,
    residents: [me],
    roles: ["coordinator"],
    now,
    services: {
      agent: async (call) => {
        if (call === "get") {
          if (!current) throw new Error("Offline");
          return current;
        }
        if (call === "list") return { jobs: [] };
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, args = {}, options) {
        calls.push({ app, command, args, confirmed: options?.confirmed === true, cached: !!options?.idempotencyKey });
        return { ok: true as const, data: archived };
      },
    },
  });
  device.seed(city, { type: "city/role", key: "office", to: city, at: now - 100, body: { who: me, kind: "coordinator", ok: true } });
  await device.settle();
  const ops = device.model<DemosModel>("demos").commands;
  await ops.saveBot.run({ id: "content", name: "Studio", plugins: plugins ?? ["archive"] });
  const view = await ops.open.run({ job: request.job });
  expect(view.ok && view.data.deliverables.length).toBe(2);
  return {
    ops,
    device,
    calls,
    change: (value: typeof current) => {
      current = value;
    },
  };
}
test("archiveRecap signs only the verified article with original event, sources, photo, times, pages and actual media versions", async () => {
  const { ops, calls, device } = await setup();
  expect(ops.archiveRecap.confirm).toBe(true);
  expect(await ops.archiveRecap.run(request)).toEqual({ ok: true, data: archived });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    app: "archive",
    command: "composeArticle",
    confirmed: true,
    args: {
      channel: event,
      recording: audio,
      slides,
      lang: "en",
      cover: photo,
      expect: {
        slides: "deck-cid",
        transcript: "caption-cid",
        pages: 5,
        parts: source.recordingParts,
        photos: [{ id: recapBlockId(photo), cid: "photo" }],
      },
    },
  });
  const article = compileManuscript(String(calls[0]?.args.markdown));
  expect(article).toMatchObject({
    title: story.title,
    lead: "An experiment.",
    sections: [
      {
        title: "Measuring time",
        t: 24000,
        slide: 2,
        paragraphs: [
          { text: "Light and darkness." },
          { kind: "figure", slide: 3, text: "A real chart" },
          { kind: "quote", text: "One more day.", t: 47000 },
        ],
      },
    ],
  });
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});
test("a cached draft, withdrawn or unverified work, changed body, mismatched owner, extra draft or stale source cannot be published", async () => {
  const { ops, device, change, calls } = await setup();
  for (const invalid of [
    undefined,
    { ...remote, profile: "assistant" },
    { ...remote, owner: city },
    { ...remote, bot: "another" },
    { ...remote, tainted: true },
    { ...remote, state: "stopped" },
    { ...remote, events: remote.events.slice(0, 1) },
    { ...remote, deliverables: [] },
    { ...remote, deliverables: [story, manuscript, story] },
    { ...remote, deliverables: [manuscript, { ...story, body: story.body.replace("Light", "Nothing") }] },
    {
      ...remote,
      events: [
        ...remote.events,
        { seq: 3, at: now, kind: "routine", data: JSON.stringify({ manual: true, recap: { ...source, event: "other" } }) },
      ],
    },
  ]) {
    change(invalid);
    expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  }
  change(remote);
  expect((await ops.archiveRecap.run({ ...request, deliverableId: "manuscript" })).ok).toBe(false);
  expect(calls).toHaveLength(0);
  expect((await ops.adopt.run({ job: request.job, deliverableId: "story", target: "archive_item" })).ok).toBe(false);
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});
test("a Bot without Archive cannot send a validated pair to the command bus", async () => {
  const { ops, calls, device } = await setup(["post"]);
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(calls).toEqual([]);
  device.dispose();
});

test("a verified caption track keeps both sentences spoken in the same second and rejects inconsistent clock data", async () => {
  for (const valid of [true, false]) {
    const body = JSON.stringify({
      edition: "manuscript",
      verbatim: true,
      slideCount: 5,
      cueTimes: [2010, 540, valid ? 2650 : 3610, 320],
      blocks: [
        { kind: "image", cid: "slide", slide: 3 },
        { kind: "paragraph", timeLabel: "0:02", text: "[0:02] 1 · Good morning.\n[0:02] 2 · Hello." },
      ],
    });
    const { device, ops, calls } = await setup(undefined, { ...remote, deliverables: [{ ...manuscript, body }, story] });
    expect((await ops.archiveRecap.run(request)).ok).toBe(valid);
    if (valid)
      expect(calls[0]?.args.captions).toEqual([
        { t: 2010, d: 540, sp: "1", text: "Good morning." },
        { t: 2650, d: 320, sp: "2", text: "Hello." },
      ]);
    else expect(calls).toHaveLength(0);
    device.dispose();
  }
});

test("verified verbatim captions, including the later recording part, are passed on as timed lines", async () => {
  const body = JSON.stringify({
    edition: "manuscript",
    verbatim: true,
    slideCount: 5,
    blocks: [
      { kind: "image", cid: "slide", slide: 3 },
      {
        kind: "paragraph",
        timeLabel: "0:02",
        text: "[0:02] 1 · Good morning.\n[0:34] (#3) Before the break.\n[1:03] 2 · One final question.",
      },
    ],
  });
  const { ops, device, calls } = await setup(undefined, { ...remote, deliverables: [{ ...manuscript, body }, story] });
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  expect(calls[0]?.args.captions).toMatchObject([
    { t: 2000, sp: "1", text: "Good morning." },
    { t: 34000, text: "Before the break." },
    { t: 63000, sp: "2", text: "One final question." },
  ]);
  device.dispose();
});

test("the visible headline and summary, first paragraph anchors, images and both audio parts survive a retry", async () => {
  const blocks = [
    { kind: "heading", text: "Light" },
    { kind: "paragraph", timeLabel: "0:05", text: "First interval.", slide: 3 },
    { kind: "image", timeLabel: "0:08", cid: "photo", caption: "A real photo" },
    { kind: "heading", text: "Darkness" },
    { kind: "paragraph", timeLabel: "0:40", text: "Second interval.", slide: 3 },
    { kind: "image", timeLabel: "0:44", cid: "slide", caption: "Measured values", slide: 3 },
  ];
  const reviewed = {
    ...story,
    title: "Outside heading",
    summary: "Introduction users saw.",
    body: JSON.stringify({ edition: "story", title: "Approved title", blocks }),
  };
  const { ops, device, calls } = await setup(undefined, { ...remote, deliverables: [manuscript, reviewed] });
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  expect(calls).toHaveLength(2);
  expect(calls.every((call) => !call.cached)).toBe(true);
  const parsed = compileManuscript(String(calls[0]?.args.markdown));
  expect(parsed).toMatchObject({
    title: "Approved title",
    lead: reviewed.summary,
    sections: [
      { t: 5000, slide: 3, title: "Light", paragraphs: [{ text: "First interval." }, { t: 8000, photo: recapBlockId(photo) }] },
      { t: 40000, slide: 3, title: "Darkness", paragraphs: [{ text: "Second interval." }, { t: 44000, slide: 3 }] },
    ],
  });
  expect(calls[0]?.args.expect).toMatchObject({ parts: source.recordingParts });
  device.dispose();
});

test("unversioned old drafts remain available to read but cannot be silently applied to new audio", async () => {
  const { recordingParts: _, ...old } = source;
  const [firstEvent, secondEvent] = remote.events;
  if (!firstEvent || !secondEvent) throw new Error("Missing events");
  const { device, ops, calls } = await setup(undefined, {
    ...remote,
    events: [{ ...firstEvent, data: JSON.stringify({ recap: old }) }, secondEvent],
  });
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(calls).toHaveLength(0);
  device.dispose();
});

test("a source link is not a substitute for the whole body and a multiline introduction cannot change the headline", async () => {
  const blocks = [
    { kind: "paragraph", timeLabel: "0:05", text: "Actual text." },
    { kind: "image", cid: "slide", slide: 3 },
    { kind: "paragraph", text: "https://example.org/archive/e/lecture" },
  ];
  for (const lead of ["", "First line.\n# Another title"]) {
    const revised = { ...story, summary: story.title, body: JSON.stringify({ edition: "story", blocks, lead }) };
    const { ops, device, calls } = await setup(undefined, { ...remote, deliverables: [manuscript, revised] });
    const res = await ops.archiveRecap.run(request);
    expect(res.ok).toBe(Boolean(lead));
    if (lead)
      expect(compileManuscript(String(calls[0]?.args.markdown))).toMatchObject({
        title: story.title,
        lead: "First line. # Another title",
        sections: [{ t: 5000 }],
      });
    else expect(calls).toHaveLength(0);
    device.dispose();
  }
});

test("a conversation opens its writing job in the background and only a confirmed personal Post import counts as saved", async () => {
  const calls: unknown[] = [];
  const parent = {
    ...remote,
    job: "parent",
    bot: "pol",
    profile: "assistant",
    deliverables: [],
    events: [
      { seq: 1, kind: "user", at: now - 10, data: JSON.stringify({ text: "Write it" }) },
      {
        seq: 2,
        kind: "tool_result",
        at: now - 9,
        data: JSON.stringify({ tool: "event_materials", result: { draft: { job: remote.job, state: "done" } } }),
      },
    ],
  };
  let readback = false;
  const device = start(demos, {
    city,
    me,
    roles: ["coordinator"],
    now,
    services: {
      agent: async (call, args) => {
        if (call === "get")
          return args.job === "parent"
            ? parent
            : {
                ...remote,
                bot: "pol",
                deliverables: [story],
                events: [
                  { seq: 1, at: now - 5, kind: "routine", data: JSON.stringify({ parentJob: "parent", manual: true, recap: source }) },
                  { seq: 2, at: now - 4, kind: "user", data: JSON.stringify({ text: "Private editorial brief" }) },
                  { seq: 3, at: now - 1, kind: "done", data: JSON.stringify({ verified: true }) },
                ],
              };
        if (call === "list") return { jobs: [] };
        return {};
      },
    },
    commandBus: {
      async listApps() {
        return [];
      },
      async describeApp() {
        return undefined;
      },
      async invoke(app, command, args) {
        calls.push([app, command, args]);
        return { ok: true as const, data: readback ? { draftId: "my-draft" } : {} };
      },
    },
  });
  try {
    const model = device.model<DemosModel>("demos");
    const ops = model.commands;
    const article = () => model.sources.state.getSnapshot().libraryTasks.find((t) => t.job === remote.job);
    await ops.open.run({ job: "parent" });
    await device.settle();
    expect(calls).toEqual([["post", "syncRecaps", { job: remote.job, wait: true }]]);
    expect(article()?.postDraftId).toBeUndefined();
    expect(model.sources.state.getSnapshot().active?.job).toBe("parent");
    const current = model.sources.state.getSnapshot();
    expect(
      projectChat(current.active, current.libraryTasks)
        .rows.filter((row) => row.turn.kind === "deliverable")
        .map((row) => row.task.job),
    ).toEqual([remote.job]);
    expect(selectedDraft(current.active, article(), { job: remote.job, deliverableId: story.id })?.title).toBe(story.title);
    await ops.configure.run({ disabledPlugins: ["post"] });
    await ops.configure.run({ refresh: true });
    await device.settle();
    expect(calls).toHaveLength(1);
    await ops.configure.run({ disabledPlugins: ["archive"] });
    await device.settle();
    expect(calls).toHaveLength(1);
    await ops.configure.run({ disabledPlugins: [] });
    await device.settle();
    expect(calls).toHaveLength(2);
    expect(article()?.postDraftId).toBeUndefined();
    device.as(me, []);
    await device.settle();
    expect(article()).toBeUndefined();
    readback = true;
    const edits = cell(0);
    device.ctx.provide("domain.post", { edits: derive([edits], (x) => x) });
    device.as(me, ["coordinator"]);
    await device.settle();
    expect(article()?.postDraftId).toBe("my-draft");
    await ops.configure.run({ refresh: true });
    await device.settle();
    expect(calls).toHaveLength(4);
    expect(calls[3]).toEqual(["post", "show", { id: "my-draft", recapJob: remote.job, recapVersion: source.id }]);
    expect(article()?.postDraftId).toBe("my-draft");
    edits.set(1);
    edits.set(2);
    await device.settle();
    expect(calls).toHaveLength(5);
    expect(calls[4]).toEqual(calls[3]);
    await ops.configure.run({ disabledPlugins: ["post"] });
    edits.set(3);
    await ops.open.run({ job: remote.job });
    await device.settle();
    expect(calls).toHaveLength(5);
    expect(device.records("demos/receipt")).toHaveLength(0);
  } finally {
    device.dispose();
  }
});
