import { cell, derive, recapBlockId } from "@pol/app-kit";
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
  { kind: "image", cid: "photo", cover: true },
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
const expectedWork = `recap-${recapBlockId(`${event}\0${audio}`).slice(0, 32)}`;
const expectedId = recapBlockId(`work:${expectedWork}`);
const code = expectedId.slice(0, 10);
const archived = {
  id: expectedId,
  code,
  channelId: recapBlockId(event),
  created: true,
  articleCreated: true,
  pending: false,
  lang: "en",
  sections: 1,
  href: `/archive/b/${code}?article=en`,
};

async function readStoredArticleJson(device: ReturnType<typeof start>, cid: string) {
  const bytes = await device.ctx.files.read(cid);
  if (!bytes) throw new Error(`Missing stored article JSON: ${cid}`);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function setup(plugins?: string[], initial = remote, who = me) {
  const calls: { app: string; command: string; args: Readonly<Record<string, unknown>>; confirmed: boolean; cached: boolean }[] = [];
  let current: typeof remote | undefined = initial;
  const device = start(demos, {
    city,
    me: who,
    residents: [who],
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
  device.seed(city, { type: "city/role", key: "office", to: city, at: now - 100, body: { who, kind: "coordinator", ok: true } });
  await device.settle();
  const ops = device.model<DemosModel>("demos").commands;
  await ops.saveBot.run({ id: "content", name: "Studio", plugins: plugins ?? ["archive"] });
  const view = await ops.open.run({ job: request.job });
  expect(view.ok && view.data.deliverables.length).toBe(initial.deliverables.length);
  return {
    ops,
    device,
    calls,
    change: (value: typeof current) => {
      current = value;
    },
  };
}

test("archiveRecap writes a standalone Recap arc/article without calling archive.composeArticle", async () => {
  const { ops, calls, device } = await setup();
  expect(ops.archiveRecap.confirm).toBe(true);
  expect(await ops.archiveRecap.run(request)).toEqual({ ok: true, data: archived });
  expect(calls).toHaveLength(0);
  const records = device.records("arc/article");
  expect(records).toHaveLength(1);
  const savedRecord = records[0];
  expect(savedRecord?.header.key).toBe(`${expectedWork}:en`);
  expect(savedRecord?.body).toMatchObject({
    kind: "recap",
    work: expectedWork,
    title: story.title,
    about: "An experiment.",
    event,
    from: [audio, slides, photo],
    pages: 5,
    lang: "en",
  });
  expect(savedRecord?.body?.deck).toBeUndefined();
  const storedJson = await readStoredArticleJson(device, String(savedRecord?.body?.file));
  expect(storedJson).toMatchObject({
    lang: "en",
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
  const { ops, device, change } = await setup();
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
  expect(device.records("arc/article")).toHaveLength(0);
  expect((await ops.adopt.run({ job: request.job, deliverableId: "story", target: "archive_item" })).ok).toBe(false);
  expect(device.records("arc/item")).toHaveLength(0);
  device.dispose();
});

test("a Bot without Archive cannot publish a Recap to Archive", async () => {
  const { ops, device } = await setup(["post"]);
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(device.records("arc/article")).toEqual([]);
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
    const { device, ops } = await setup(undefined, { ...remote, deliverables: [{ ...manuscript, body }, story] });
    expect((await ops.archiveRecap.run(request)).ok).toBe(valid);
    if (valid) {
      const rec = device.records("arc/article")[0];
      const storedJson = await readStoredArticleJson(device, String(rec?.body?.file));
      expect(storedJson.captions).toEqual([
        { t: 2010, d: 540, sp: "1", text: "Good morning." },
        { t: 2650, d: 320, sp: "2", text: "Hello." },
      ]);
    } else {
      expect(device.records("arc/article")).toHaveLength(0);
    }
    device.dispose();
  }
});

test("verified verbatim captions, including the later recording part, are stored as timed lines", async () => {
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
  const { ops, device } = await setup(undefined, { ...remote, deliverables: [{ ...manuscript, body }, story] });
  expect((await ops.archiveRecap.run(request)).ok).toBe(true);
  const rec = device.records("arc/article")[0];
  const storedJson = await readStoredArticleJson(device, String(rec?.body?.file));
  expect(storedJson.captions).toMatchObject([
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
    { kind: "image", timeLabel: "0:08", cid: "photo" },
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
  const { ops, device } = await setup(undefined, { ...remote, deliverables: [manuscript, reviewed] });
  const first = await ops.archiveRecap.run(request);
  expect(first.ok && first.data.created).toBe(true);
  const second = await ops.archiveRecap.run(request);
  expect(second.ok && second.data.created).toBe(false);
  const rec = device.records("arc/article")[0];
  const parsed = await readStoredArticleJson(device, String(rec?.body?.file));
  expect(parsed).toMatchObject({
    title: "Approved title",
    lead: reviewed.summary,
    sections: [
      { t: 5000, slide: 3, title: "Light", paragraphs: [{ text: "First interval." }, { t: 8000, photo: recapBlockId(photo) }] },
      { t: 40000, slide: 3, title: "Darkness", paragraphs: [{ text: "Second interval." }, { t: 44000, slide: 3 }] },
    ],
  });
  device.dispose();
});

test("unversioned old drafts remain available to read but cannot be silently applied to new audio", async () => {
  const { recordingParts: _, ...old } = source;
  const [firstEvent, secondEvent] = remote.events;
  if (!firstEvent || !secondEvent) throw new Error("Missing events");
  const { device, ops } = await setup(undefined, {
    ...remote,
    events: [{ ...firstEvent, data: JSON.stringify({ recap: old }) }, secondEvent],
  });
  expect((await ops.archiveRecap.run(request)).ok).toBe(false);
  expect(device.records("arc/article")).toHaveLength(0);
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
    const { ops, device } = await setup(undefined, { ...remote, deliverables: [manuscript, revised] });
    const res = await ops.archiveRecap.run(request);
    expect(res.ok).toBe(Boolean(lead));
    if (lead) {
      const rec = device.records("arc/article")[0];
      expect(await readStoredArticleJson(device, String(rec?.body?.file))).toMatchObject({
        title: story.title,
        lead: "First line. # Another title",
        sections: [{ t: 5000 }],
      });
    } else {
      expect(device.records("arc/article")).toHaveLength(0);
    }
    device.dispose();
  }
});

test("slide-less event Recaps save to standalone arc/article without deck, group bilingual editions by work, and link Replay deck when present", async () => {
  const editorDid = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const speakerDid = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const slidelessSource = {
    id: "cd".repeat(16),
    event: `${speakerDid}~strong-within`,
    from: [`${speakerDid}~audio-only`],
    durationMs: 90_000,
    slideCount: 0,
    transcript: "caption-cid",
    audio: "part-1",
    recordingParts: [{ cid: "part-1", offset: 0 }],
    parts: [{ cid: "part-1", mime: "audio/mp4", offset: 0 }],
    reviewOnly: true,
    pictures: [],
  };
  const enDraft = {
    id: "recap-en",
    kind: "post_article",
    title: "Strength governs metabolic longevity",
    summary: "Resistance training anchors metabolic reserve across aging cohorts.",
    createdAt: now - 2,
    body: JSON.stringify({
      lang: "en",
      lead: "Resistance training anchors metabolic reserve across aging cohorts.",
      blocks: [
        { kind: "heading", level: 2, text: "Muscle mass bounds insulin clearance", timeLabel: "0:12" },
        { kind: "paragraph", text: "Skeletal muscle clears postprandial glucose load in adult cohorts." },
        { kind: "quote", timeLabel: "0:38", text: "Grip strength tracks all-cause survival better than BMI alone." },
      ],
    }),
  };
  const zhDraft = {
    id: "recap-zh",
    kind: "post_article",
    title: "肌力决定代谢储备下限",
    summary: "抗阻训练在衰老队列中维持长期代谢储备。",
    createdAt: now - 1,
    body: JSON.stringify({
      lang: "zh-Hans",
      lead: "抗阻训练在衰老队列中维持长期代谢储备。",
      blocks: [
        { kind: "heading", level: 2, text: "骨骼肌容积决定餐后葡萄糖清除率", timeLabel: "0:12" },
        { kind: "paragraph", text: "成人队列中骨骼肌承担餐后主要的葡萄糖摄取与清除。" },
        { kind: "quote", timeLabel: "0:38", text: "握力对全因生存期的预测力高于单纯体重指数。" },
      ],
    }),
  };
  const slidelessRemote = {
    ...remote,
    owner: editorDid,
    deliverables: [enDraft, zhDraft],
    events: [
      { seq: 1, at: now - 5, kind: "routine", data: JSON.stringify({ manual: true, recap: slidelessSource }) },
      { seq: 2, at: now - 1, kind: "done", data: JSON.stringify({ verified: true }) },
    ],
  };
  const { ops, device } = await setup(undefined, slidelessRemote, editorDid);
  device.seed(speakerDid, {
    type: "ev/event",
    key: "strong-within",
    to: city,
    at: now - 500,
    body: {
      title: "Strong From Within",
      start: now - 400,
      end: now - 200,
      place: "Main Hall",
      about: "Resistance training mechanisms",
      agenda: [{ at: now - 400, title: "Keynote", who: "Dr. Lin", by: speakerDid }],
    },
  });
  await device.settle();

  const savedEn = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-en", lang: "en" });
  expect(savedEn.ok).toBe(true);
  const savedZh = await ops.archiveRecap.run({ job: request.job, deliverableId: "recap-zh", lang: "zh-Hans" });
  expect(savedZh.ok).toBe(true);

  const slidelessRecords = device.records("arc/article");
  expect(slidelessRecords).toHaveLength(2);
  const enRec = slidelessRecords.find((r) => r.body?.lang === "en");
  const zhRec = slidelessRecords.find((r) => r.body?.lang === "zh-Hans");
  expect(enRec?.body?.work).toBeDefined();
  expect(enRec?.body?.work).toBe(zhRec?.body?.work);
  expect(enRec?.body?.kind).toBe("recap");
  expect(enRec?.body?.deck).toBeUndefined();
  expect(enRec?.body?.slides).toBeUndefined();
  expect(enRec?.body?.pages).toBeUndefined();
  expect(enRec?.body?.creator).toEqual([
    { did: speakerDid, name: "Dr. Lin", roleName: "Speaker" },
    { did: editorDid, roleName: "Editor" },
  ]);
  expect(JSON.stringify(enRec?.body?.creator)).not.toContain("Compiler");
  device.dispose();

  const pairedRemote = {
    ...remote,
    owner: editorDid,
  };
  const paired = await setup(undefined, pairedRemote, editorDid);
  paired.device.seed(city, {
    type: "arc/deck",
    key: "slides",
    to: city,
    at: now - 300,
    body: {
      event,
      take: audio,
      title: "Clocks Replay",
      pages: 5,
      files: [{ cid: "deck-cid", type: "application/pdf", size: 2048, name: "clocks.pptx.pdf" }],
    },
  });
  await paired.device.settle();
  const savedPaired = await paired.ops.archiveRecap.run(request);
  expect(savedPaired.ok).toBe(true);
  const pairedRec = paired.device.records("arc/article")[0];
  expect(pairedRec?.body).toMatchObject({
    kind: "recap",
    work: expectedWork,
    deck: slides,
    pages: 5,
    creator: [{ did: editorDid, roleName: "Editor" }],
  });
  paired.device.dispose();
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
