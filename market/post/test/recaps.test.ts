import { RECAP_TASK_PREFIX } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { blocksToTiptapDoc, tiptapDocToBlocks } from "../src/client/article-doc.ts";
import { buildZuPostCityPayload } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { PostModel, PostSnapshot } from "../src/model.ts";
import { DraftStore, hydrateDraft, storedDraft } from "../src/pod-store.ts";
import { drivePost } from "./cmd-driver.ts";

const city = "did:zu:city";
const me = "did:zu:editor";
const now = 1_800_000_000_000;
const id = "a6".repeat(16);
const event = `${me}~session`;
const from = [`${me}~take`, `${me}~slides`];
const cid = "bafkreic2zcke23h2mxslnzz5rmr45nwuxvzify5kw6pqw4eh7dujqsp4ju";
const recap = { id, event, from, transcript: "text", pictures: [{ cid, ref: from[1], mime: "image/png", size: 64, slide: 3 }] };
const story = [
  { kind: "paragraph", text: "Why the library matters." },
  { kind: "image", cid, caption: "At the door" },
];
const manuscript = [
  { kind: "paragraph", text: "The speaker opened with a question.", timeLabel: "0:03" },
  { kind: "quote", text: "Can everyone get in?", timeLabel: "65:45" },
];
const draft = (edition: string, blocks: object[]) => ({
  id: edition,
  title: edition,
  kind: "post_article",
  body: JSON.stringify({ edition, lead: "Introduction", blocks }),
  summary: edition,
  createdAt: now,
});
const summary = {
  job: "recap-1",
  bot: "pol",
  owner: city,
  role: "editor",
  profile: "writing",
  state: "done",
  ask: `${RECAP_TASK_PREFIX + id}]`,
  deliverableCount: 2,
  checkpointCount: 1,
  tokens: 35,
  steps: 2,
  updatedAt: now,
  createdAt: now,
};
const complete = {
  ...summary,
  tainted: false,
  events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ routineId: "r1", recap }) }],
  deliverables: [draft("manuscript", manuscript), draft("story", story)],
};

const comms = {
  ...summary,
  job: "editor-task",
  owner: me,
  bot: "bot-reports",
  ask: "Turn the latest recording and slides into a story and an edited transcript.",
};
const finished = {
  ...complete,
  ...comms,
  events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ manual: true, recap }) }],
};

function editorial(agent: FakeService, coordinator = false) {
  const device = start(postApp, { city, me, now, roles: coordinator ? ["coordinator"] : [], residents: [me], services: { agent } });
  const model = drivePost(device.model<PostModel>("post"));
  const snapshot = () => model.sources.studio.getSnapshot();
  return { device, model, snapshot, drafts: () => snapshot().drafts.filter((d) => d.id.startsWith("recap-")) };
}

function checkBridge(snapshot: PostSnapshot) {
  const lead = `recap-${id}-story`;
  const edited = `recap-${id}-manuscript`;
  const payload = buildZuPostCityPayload(snapshot);
  expect(payload.drafts).toHaveLength(2);
  expect(payload.drafts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: lead, edition: "story", pairedDraftId: edited, eventId: event, fromRefs: from }),
      expect.objectContaining({ id: edited, edition: "manuscript", pairedDraftId: lead, eventId: event, fromRefs: from }),
    ]),
  );
  return { lead, edited };
}

test("an older recap with a distinct opening photo arrives with a cover, preserving explicit inline choices", async () => {
  const hero = { kind: "image", cid: "portrait", caption: "Opening scene" };
  const source = { ...recap, pictures: [...recap.pictures, { cid: hero.cid, ref: from[0], mime: "image/jpeg", size: 240 }] };
  const delivery = {
    ...finished,
    events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ manual: true, recap: source }) }],
    deliverables: [draft("story", [hero, ...story]), draft("manuscript", [{ ...hero, cover: false }, ...manuscript, ...story.slice(-1)])],
  };
  const { device, snapshot } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : delivery));
  await device.settle();
  const { drafts } = buildZuPostCityPayload(snapshot());
  const illustrated = drafts.find((d) => d.edition === "story");
  const talk = drafts.find((d) => d.edition === "manuscript");
  expect(illustrated?.articleBlocks?.[0]).toMatchObject({ kind: "image", cover: true, assetCids: ["portrait"] });
  expect(illustrated?.articleBlocks?.at(-1)).toMatchObject({ kind: "image", assetCids: [cid] });
  expect(talk?.articleBlocks?.some((b) => b.cover)).toBe(false);
  device.dispose();
});

test("both recap editions keep a distinct cover and full source text from the inbox through an editor save and ZuPost", async () => {
  const cover = { kind: "image", cid: "banner", cover: true, caption: "Cover by Artist" };
  const opening = { kind: "image", cid, caption: "Opening photo", timeLabel: "0:02" };
  const source = { ...recap, pictures: [...recap.pictures, { cid: cover.cid, ref: from[0], mime: "image/jpeg", size: 500 }] };
  const link = "https://example.org/archive?session=2";
  const chapters = Array.from({ length: 357 }, (_, i) => ({
    kind: "paragraph",
    text: `Section ${i}. ${"A paragraph of the transcript. ".repeat(3)}`,
    timeLabel: `${i}:15`,
  }));
  const closing = { kind: "quote", text: `The last question. ${link}`, cite: "Speaker", timeLabel: "357:15" };
  const delivery = {
    ...finished,
    events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ manual: true, recap: source }) }],
    deliverables: [
      draft("story", [opening, cover, { kind: "paragraph", text: `Illustrated story. ${link}` }]),
      draft("manuscript", [cover, opening, ...chapters, closing]),
    ],
  };
  const { device, model, drafts, snapshot } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : delivery));
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const { edited } = checkBridge(snapshot());
  const transcript = drafts().find((d) => d.id === edited);
  if (!transcript) throw new Error("Missing manuscript");
  expect(transcript.blocks).toHaveLength(360);
  const doc = blocksToTiptapDoc(transcript.blocks);
  const blocks = tiptapDocToBlocks(doc, now, transcript.blocks);
  const credits = { creator: [{ name: "Speaker" }], creditText: "Photos by Artist" };
  await model.saveDraft({ ...transcript, ...credits, title: "Reviewed", blocks });
  doc.content?.unshift({ type: "paragraph", content: [{ type: "text", text: "New introduction" }] });
  const oversize = tiptapDocToBlocks(doc, now, blocks);
  expect(await model.commands.update.run({ id: edited, blocks: oversize })).toMatchObject({ ok: false });
  const saved = (await DraftStore.list(device.ctx.data)).find((item) => item.key === edited);
  if (!saved) throw new Error("Missing saved manuscript");
  const local = hydrateDraft(saved.value);
  expect(local.blocks).toHaveLength(360);
  expect(local.blocks?.at(-1)).toMatchObject(closing);
  const payload = buildZuPostCityPayload(snapshot());
  for (const article of payload.drafts) {
    expect(article).toMatchObject({ format: "article", assetCids: ["banner", cid], fromRefs: from, eventId: event });
    expect(article.articleBlocks?.[0]).toMatchObject({ kind: "image", assetCids: ["banner"], cover: true, caption: cover.caption });
    expect(article.articleBlocks?.[1]).toMatchObject({
      kind: "image",
      assetCids: [cid],
      caption: opening.caption,
      timeLabel: "0:02",
      slide: 3,
    });
    expect(article.articleBlocks?.[1]).not.toHaveProperty("cover");
    expect(article.assets?.[0]).toMatchObject({ cid: "banner", fromRef: from[0], alt: cover.caption });
    expect(article.plainText).toContain(link);
  }
  const outgoing = payload.drafts.find((d) => d.id === edited);
  expect(outgoing).toMatchObject({ ...credits, title: "Reviewed", edition: "manuscript" });
  expect(outgoing?.articleBlocks).toHaveLength(360);
  expect(outgoing?.articleBlocks?.at(-1)).toEqual(closing);
  expect(drafts().every((d) => !d.segments.length && !d.targets.length)).toBe(true);
});

test("a declined X Article never falls back to a public thread for either recap edition", async () => {
  const attempts: ValueMap[] = [];
  const device = start(postApp, {
    me,
    city,
    now,
    residents: [me],
    services: {
      agent: async (method) => (method === "list" ? { jobs: [comms] } : finished),
      x: async (method, input) => {
        if (method === "state")
          return { on: true, broken: false, authKind: "oauth", queued: 0, account: { id: "writer", handle: "writer", name: "Writer" } };
        if (method === "publish") {
          attempts.push(input);
          throw failure("bad", "X 403: Premium required");
        }
        return {};
      },
    },
  });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const editions = model.sources.studio.getSnapshot().drafts.filter((draft) => draft.id.startsWith("recap-"));
  expect(editions).toHaveLength(2);
  for (const edition of editions) {
    await model.saveDraft({ ...edition, targets: [{ platform: "x", owner: "me", account: "writer" }] });
    const result = await model.publishDraft({ draftId: edition.id });
    expect(result.sentCount).toBe(0);
    expect(result.errors).toHaveLength(1);
  }
  expect(attempts).toHaveLength(2);
  expect(attempts.every((attempt) => attempt.article)).toBe(true);
  expect(device.records("post/note")).toHaveLength(0);
});

test("only the last routine snapshot can authorize the source references and images of both editions", async () => {
  const latestRef = `${me}~revised`;
  const source = { ...recap, from: [latestRef], pictures: [{ cid, ref: latestRef, mime: "image/webp", size: 123 }] };
  const events = [
    ...finished.events,
    { kind: "routine", at: now + 1, seq: 2, data: JSON.stringify({ manual: true, recap: source }) },
    { kind: "user", at: now + 2, seq: 3, data: "" },
  ];
  const { device, drafts, snapshot } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : { ...finished, events }));
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  for (const draft of buildZuPostCityPayload(snapshot()).drafts) {
    expect(draft.fromRefs).toEqual([latestRef]);
    if (draft.edition === "story") expect(draft.assets).toMatchObject([{ cid, fromRef: latestRef, mime: "image/webp", size: 123 }]);
  }
});

test.each(["{}", JSON.stringify({ manual: true, recap: { ...recap, pictures: [{ ...recap.pictures[0], cid: "replacement" }] } })])(
  "does not recover withdrawn media from an older routine snapshot (%#)",
  async (data) => {
    const events = [...finished.events, { kind: "routine", at: now + 1, seq: 2, data }];
    const { device, drafts } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : { ...finished, events }));
    await device.settle();
    expect(device.calls.some((c) => c.call === "get")).toBe(true);
    expect(drafts()).toHaveLength(0);
  },
);

test("short-post destinations cannot publish or schedule an article recap as a thread", async () => {
  const device = start(postApp, {
    me,
    city,
    now,
    residents: [me],
    services: {
      agent: async (method) => (method === "list" ? { jobs: [comms] } : finished),
      bsky: async (method) => {
        if (method === "state")
          return { on: true, broken: false, authKind: "password", queued: 0, account: { id: "writer", handle: "writer", name: "Writer" } };
        return {};
      },
    },
  });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const edition = model.sources.studio.getSnapshot().drafts.find((draft) => draft.id.endsWith("-manuscript"));
  if (!edition) throw new Error("Missing manuscript");
  await model.saveDraft({ ...edition, targets: [{ platform: "bsky", owner: "me", account: "writer" }] });
  const invalid = { ok: false, error: { code: "invalid", field: "targets", messageKey: "Choose a platform that supports articles." } };
  expect(await model.commands.publish.run({ id: edition.id })).toMatchObject(invalid);
  expect(await model.commands.schedule.run({ id: edition.id, runAt: now + 60_000 })).toMatchObject(invalid);
  expect(device.calls.some((c) => c.call === "publish" || c.call === "schedule")).toBe(false);
});

test("an editor’s own ad hoc recap arrives as one linked, unscheduled ZuPost pair", async () => {
  const { device, model, drafts, snapshot } = editorial(async (method, input) => {
    if (method === "list" && input.owner === me) return { jobs: [comms] };
    if (method === "get" && input.job === comms.job) return finished;
    throw new Error(method);
  });
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(device.calls.map((c) => c.call)).toEqual(["list", "get"]);
  const { lead } = checkBridge(snapshot());
  expect(await model.commands.syncRecaps.run({ job: comms.job })).toEqual({ ok: true, data: { draftId: lead } });
  expect(drafts()).toMatchObject([
    { event, from, targets: [], segments: [] },
    { event, from, targets: [], segments: [] },
  ]);
  expect(drafts().some((d) => d.scheduledAt || d.submitted)).toBe(false);
  expect(device.records("post/note")).toHaveLength(0);
});

function setup(detail: ValueMap, coordinator = true, older = false) {
  const calls: string[] = [];
  const agent: FakeService = async (method) => {
    calls.push(method);
    if (method === "routine-list")
      return {
        routines: [{ id: "routine", bot: "pol", owner: city, schedule: "after-event:30", lastJob: summary.job, lastStatus: "done" }],
      };
    if (method === "list") return { jobs: older ? [] : [summary] };
    if (method === "get") return detail;
    throw new Error(method);
  };
  const device = start(postApp, { city, me, now, roles: coordinator ? ["coordinator"] : [], residents: [me], services: { agent } });
  const model = drivePost(device.model<PostModel>("post"));
  return { device, model, calls, drafts: () => model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-")) };
}

test("a new recap opens the edited article first and preserves its slides, spoken lines and explicit edition choices", async () => {
  const spoken = "[0:02] A · Hello!\n[0:06] B · How does it work?";
  const pictures = [1, 2].map((slide) => ({ ...recap.pictures[0], slide }));
  const body = {
    edition: "manuscript",
    verbatim: true,
    slideCount: 160,
    blocks: [
      { kind: "image", cid, slide: 1 },
      { kind: "paragraph", text: spoken, timeLabel: "0:02", slide: 1 },
      { kind: "image", cid, slide: 2 },
      { kind: "paragraph", text: "[0:15] A · Let’s find out.", timeLabel: "0:15", slide: 2 },
    ],
  };
  const { model, device, drafts } = setup({
    ...complete,
    events: [{ kind: "routine", at: now, seq: 1, data: JSON.stringify({ recap: { ...recap, pictures, slideCount: body.slideCount } }) }],
    deliverables: [draft("story", story), { ...draft("manuscript", []), body: JSON.stringify(body) }],
  });
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const [source, article] = drafts();
  if (!source || !article) throw new Error("Missing pair");
  expect(source).toMatchObject({ id: `recap-${id}-manuscript`, transcriptSlides: 160, targets: [] });
  expect(article).toMatchObject({ id: `recap-${id}-story`, targets: [] });
  expect(source.blocks?.map((b) => b.slide)).toEqual([1, 1, 2, 2]);
  expect(source.blocks?.[2]?.media).toMatchObject({ cid, fromRef: from[1] });
  const roundtrip = tiptapDocToBlocks(blocksToTiptapDoc(source.blocks), now, source.blocks);
  expect(roundtrip[1]).toMatchObject({ text: spoken, timeLabel: "0:02", slide: 1 });
  await model.saveDraft({ ...source, title: "Original recording", blocks: roundtrip });
  const saved = drafts().find((d) => d.id === source.id);
  if (!saved) throw new Error("Missing source draft");
  expect(hydrateDraft(storedDraft(saved))).toMatchObject({ transcriptSlides: 160, title: "Original recording" });
  const select = (edition?: "story" | "manuscript") => model.commands.syncRecaps.run({ job: summary.job, ...(edition ? { edition } : {}) });
  expect(await select()).toEqual({ ok: true, data: { draftId: article.id } });
  expect(await select("story")).toEqual({ ok: true, data: { draftId: article.id } });
  expect(await select("manuscript")).toEqual({ ok: true, data: { draftId: source.id } });
  await model.deleteDraft(source.id);
  expect(await select("manuscript")).toEqual({ ok: true, data: {} });
  expect(await select()).toEqual({ ok: true, data: { draftId: article.id } });
  expect(drafts()).toHaveLength(1);
});

test("imports a completed city recap once as two editable, unscheduled drafts without replacing human changes", async () => {
  const { device, model, calls, drafts } = setup(complete);
  await device.settle();
  await Promise.all([model.refreshConnections(), model.refreshConnections()]);
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const lead = drafts().find((d) => d.id.endsWith("-story"));
  const transcript = drafts().find((d) => d.id.endsWith("-manuscript"));
  expect(lead).toMatchObject({
    id: `recap-${id}-story`,
    event,
    from,
    targets: [],
    format: "article",
    blocks: [story[0], { kind: "image", caption: "At the door", media: { cid, origin: "archive", fromRef: from[1], mime: "image/png" } }],
  });
  expect(transcript).toMatchObject({ id: `recap-${id}-manuscript`, event, from, targets: [], blocks: manuscript });
  expect(drafts().some((d) => d.scheduledAt || d.submitted)).toBe(false);
  expect(calls.filter((c) => c === "get")).toHaveLength(1);
  if (!lead || !transcript) throw new Error("Missing pair");
  await model.saveDraft({ ...lead, title: "Reviewed by the coordinator" });
  await model.deleteDraft(transcript.id);
  await model.refreshConnections();
  expect(drafts().map((d) => d.title)).toEqual(["Reviewed by the coordinator"]);
  expect(calls.every((c) => ["list", "get", "routine-list"].includes(c))).toBe(true);
  expect(
    device.calls
      .filter((c) => c.call === "list")
      .map((c) => c.input.owner)
      .sort(),
  ).toEqual([city, me].sort());
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({ ok: true, data: { draftId: lead.id } });
  await model.deleteDraft(lead.id);
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toEqual({ ok: true, data: {} });
  expect(drafts()).toHaveLength(0);
});

test.each([
  { ...complete, owner: "did:zu:another" },
  { ...complete, tainted: true },
  { ...complete, state: "stopped" },
  { ...complete, events: [] },
  { ...complete, deliverables: [draft("story", story)] },
  { ...complete, deliverables: [draft("story", story), draft("manuscript", [{ ...story[0], timeLabel: "1:02" }])] },
  {
    ...complete,
    deliverables: [
      draft("story", [
        { kind: "paragraph", text: "Unrelated" },
        { kind: "image", cid: "foreign" },
      ]),
      draft("manuscript", manuscript),
    ],
  },
])("ignores invalid, incomplete and unverified deliveries (%#)", async (snapshot) => {
  const { device, model, drafts } = setup(snapshot);
  await device.settle();
  await model.refreshConnections();
  expect(drafts()).toHaveLength(0);
});

test("opens the exact result of an older routine outside the recent chat window", async () => {
  const { device, model, drafts } = setup(complete, true, true);
  await device.settle();
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-story` },
  });
  await model.deleteDraft(`recap-${id}-story`);
  expect(await model.commands.syncRecaps.run({ job: summary.job })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-manuscript` },
  });
  expect(await model.commands.syncRecaps.run({ job: "other" })).toEqual({ ok: true, data: {} });
});

test("a disconnected host never blocks the local editor or a direct link", async () => {
  let release: () => void = () => {};
  const remote = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent: FakeService = async (method) => {
    if (method === "routine-list")
      return {
        routines: [{ id: "routine", bot: "pol", owner: city, schedule: "after-event:30", lastStatus: "done", lastJob: summary.job }],
      };
    if (method === "list") return { jobs: [summary] };
    await remote;
    return complete;
  };
  const device = start(postApp, { city, me, now, roles: ["coordinator"], residents: [me], services: { agent } });
  const model = drivePost(device.model<PostModel>("post"));
  try {
    await device.settle();
    expect(await model.commands.syncRecaps.run({ job: summary.job })).toEqual({ ok: true, data: {} });
    expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(0);
  } finally {
    release();
  }
  await vi.waitFor(() => expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(2));
});

test("never reads city jobs for a non-coordinator", async () => {
  const { device, model, calls, drafts } = setup(complete, false);
  await device.settle();
  await model.refreshConnections();
  expect(calls).toEqual(["list"]);
  expect(device.calls[0]?.input.owner).toBe(me);
  expect(drafts()).toEqual([]);
});

test("a coordinator also sees city-owned ad hoc work without a scheduled routine", async () => {
  const { device, drafts } = editorial(async (method, input) => {
    if (method === "routine-list") return { routines: [] };
    if (method === "list") return { jobs: input.owner === city ? [{ ...comms, owner: city }] : [] };
    return { ...finished, owner: city };
  }, true);
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  device.as(me, []);
  expect(drafts()).toEqual([]);
});

test("a job link outside the latest 100 works despite an empty previous scan", async () => {
  const { device, model, drafts } = editorial(async (method, input) => {
    if (method === "list") return { jobs: [] };
    if (method === "get" && input.job === comms.job) return finished;
    throw new Error(method);
  });
  await device.settle();
  await Promise.all([model.commands.syncRecaps.run({ job: comms.job }), model.commands.syncRecaps.run({ job: comms.job })]);
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(1);
  expect(await model.commands.syncRecaps.run({ job: comms.job })).toMatchObject({ data: { draftId: `recap-${id}-story` } });
  device.as("did:zu:other", []);
  expect(drafts()).toEqual([]);
});

test("new completions become visible and a retried job cannot replace edits or restore a deleted edition", async () => {
  let job = "";
  const { device, model, drafts } = editorial(async (method) => {
    if (method === "list") return { jobs: job ? [{ ...comms, job }] : [] };
    if (method === "get") return { ...finished, job };
    throw new Error(method);
  });
  await device.settle();
  job = comms.job;
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const lead = drafts().find((d) => d.id.endsWith("-story"));
  if (!lead) throw new Error("Missing story");
  await model.saveDraft({ ...lead, title: "Cut by the editor" });
  await model.deleteDraft(`recap-${id}-manuscript`);
  job = "another-attempt";
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(async () => expect(await model.commands.syncRecaps.run({ job })).toMatchObject({ data: { draftId: lead.id } }));
  expect(drafts().map((d) => d.title)).toEqual(["Cut by the editor"]);
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(2);
});

test.each([
  { owner: city },
  { owner: "did:zu:someone" },
  { bot: "other-bot" },
  { profile: "assistant" },
  { state: "running" },
  { job: "another" },
  { tainted: true },
  { events: [{ kind: "user", at: now, seq: 1, data: JSON.stringify({ manual: true, recap }) }] },
  { events: complete.events },
  { deliverables: [draft("story", story)] },
])("keeps unrelated, hidden or incomplete results out of personal Post (%#)", async (patch) => {
  const { device, drafts } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : { ...finished, ...patch }));
  await device.settle();
  expect(device.calls.some((c) => c.call === "get")).toBe(true);
  expect(drafts()).toHaveLength(0);
});

test("does not import across an account change while waiting for a result", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { device, drafts } = editorial(async (method) => {
    if (method === "list") return { jobs: [comms] };
    await waiting;
    return finished;
  });
  await device.settle();
  expect(device.calls.some((c) => c.call === "get")).toBe(true);
  device.as("did:zu:someone", []);
  release();
  await device.settle();
  expect(drafts()).toHaveLength(0);
  expect((await device.ctx.data.read("post/draft")).filter((d) => d.key.startsWith("recap-"))).toEqual([]);
});

test("an interrupted local import stays out of ZuPost and resumes after the job leaves the recent window", async () => {
  let recent = true;
  const { device, model, snapshot, drafts } = editorial(async (method) => {
    if (method === "list") return { jobs: recent ? [comms] : [] };
    return finished;
  });
  const persist = device.ctx.data.write;
  const write = vi.spyOn(device.ctx.data, "write").mockImplementation(async (type, key, value) => {
    if (type === "post/draft" && key.endsWith("-manuscript")) throw new Error("Storage unavailable");
    await persist(type, key, value);
  });
  await device.settle();
  expect((await device.ctx.data.read("post/draft")).some((d) => d.key.endsWith("-story"))).toBe(true);
  expect(buildZuPostCityPayload(snapshot()).drafts).toHaveLength(0);
  recent = false;
  write.mockRestore();
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  checkBridge(snapshot());
});

test("unchanged unrelated two-draft conversations are not downloaded again", async () => {
  let updatedAt = now;
  const { device, model, drafts } = editorial(async (method) => {
    if (method === "list") return { jobs: [{ ...comms, updatedAt }] };
    return updatedAt === now ? { ...finished, events: [] } : finished;
  });
  await device.settle();
  device.tick(60_000);
  await model.refreshConnections();
  await device.settle();
  expect(device.calls.filter((c) => c.call === "get")).toHaveLength(1);
  updatedAt += 1;
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
});

test("receipt retries preserve the source event, both editions and the external note key", async () => {
  const { device, model, snapshot, drafts } = editorial(async (method) => (method === "list" ? { jobs: [comms] } : finished));
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const { edited } = checkBridge(snapshot());
  const input = {
    draftId: edited,
    viewerDid: me,
    cityDid: city,
    noteKey: "zupost-recap",
    platform: "substack",
    url: "https://example.com/story",
    archiveDraft: false,
  };
  const record = model.commands.upsertReceipt.run;
  const first = await record(input);
  expect(first).toEqual({ ok: true, data: { noteKey: input.noteKey, receiptCount: 1 } });
  device.tick(2_000);
  expect(await record(input)).toEqual(first);
  expect((await record({ ...input, platform: "linkedin", url: "https://example.com/summary" })).ok).toBe(true);
  expect(snapshot().posted).toMatchObject([
    { event, from, key: input.noteKey, receipts: [{ platform: "substack" }, { platform: "linkedin" }] },
  ]);
  expect(device.records("post/note")).toHaveLength(1);
  expect(drafts()).toHaveLength(2);
});
