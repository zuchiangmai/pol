import { RECAP_TASK_PREFIX, recapBlockId } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { articleToRichHtml } from "../src/article.ts";
import { blocksToTiptapDoc, tiptapDocToBlocks } from "../src/client/article-doc.ts";
import { buildZuPostCityPayload } from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { PostModel, PostSnapshot } from "../src/model.ts";
import { DraftStore, hydrateDraft, storedDraft } from "../src/pod-store.ts";
import type { PostCtx } from "../src/studio.ts";
import { drivePost } from "./cmd-driver.ts";

const city = "did:zu:city";
const me = "did:zu:editor";
const now = 1_800_000_000_000;
const id = "a6".repeat(16);
const event = `${me}~session`;
const from = [`${me}~take`, `${me}~slides`];
const cid = "bafkreic2zcke23h2mxslnzz5rmr45nwuxvzify5kw6pqw4eh7dujqsp4ju";
const recap = { id, event, from, transcript: "text", pictures: [{ cid, ref: from[1], mime: "image/png", size: 64, slide: 3 }] };
const storyEn = [
  { kind: "paragraph", text: "Why the library matters." },
  { kind: "image", cid, caption: "At the door" },
];
const storyZh = [
  { kind: "paragraph", text: "社区图书馆为何重要。" },
  { kind: "image", cid, caption: "图书馆入口" },
];
const draft = (lang: string, blocks: object[]) => ({
  id: lang,
  title: lang,
  kind: "post_article",
  body: JSON.stringify({ lang, lead: lang === "zh-Hans" ? "引言" : "Introduction", blocks }),
  summary: lang,
  createdAt: now,
});
const summary = {
  threadId: "recap-1",
  botId: "pol",
  ownerDid: me,
  state: "idle",
  title: `${RECAP_TASK_PREFIX + id}]`,
  artifactCount: 2,
  tokens: 35,
  updatedAt: now,
  createdAt: now,
};
function viewOf(
  base: typeof summary,
  opts: {
    readonly trigger?: unknown;
    readonly verified?: boolean | undefined;
    readonly deliverables?: ReturnType<typeof draft>[] | undefined;
    readonly threadId?: string | undefined;
    readonly ownerDid?: string | undefined;
    readonly botId?: string | undefined;
    readonly state?: string | undefined;
    readonly artifactCount?: number | undefined;
    readonly updatedAt?: number | undefined;
    readonly messages?: ValueMap[] | undefined;
  } = {},
) {
  const triggerJson =
    typeof opts.trigger === "string" ? opts.trigger : opts.trigger !== undefined ? JSON.stringify(opts.trigger) : undefined;
  return {
    thread: {
      threadId: opts.threadId ?? base.threadId,
      botId: opts.botId ?? base.botId,
      ownerDid: opts.ownerDid ?? base.ownerDid,
      title: base.title,
      state: opts.state ?? base.state,
      tokens: base.tokens,
      artifactCount: opts.artifactCount ?? base.artifactCount,
      ...(triggerJson !== undefined ? { origin: { kind: "routine", triggerJson, verified: opts.verified ?? false } } : {}),
      createdAt: base.createdAt,
      updatedAt: opts.updatedAt ?? base.updatedAt,
    },
    messages: opts.messages ?? [],
    cursor: 1,
    hasMoreBefore: false,
    queued: [],
    ...(opts.deliverables !== undefined ? { deliverables: opts.deliverables } : {}),
  };
}

const complete = viewOf(summary, {
  trigger: { manual: true, recap },
  deliverables: [draft("en", storyEn), draft("zh-Hans", storyZh)],
});

const comms = {
  ...summary,
  threadId: "editor-task",
  ownerDid: me,
  botId: "bot-reports",
  title: "Turn the latest recording and slides into a story and an edited transcript.",
};
const finished = viewOf(comms, {
  trigger: { manual: true, recap },
  deliverables: [draft("en", storyEn), draft("zh-Hans", storyZh)],
});

function editorial(agent: FakeService, coordinator = false) {
  const device = start(postApp, { city, me, now, roles: coordinator ? ["coordinator"] : [], residents: [me], services: { demos: agent } });
  const model = drivePost(device.model<PostModel>("post"));
  const snapshot = () => model.sources.studio.getSnapshot();
  return { device, model, snapshot, drafts: () => snapshot().drafts.filter((d) => d.id.startsWith("recap-")) };
}

test("reset removes only the viewer’s unpublished old deliveries, including edited and staged editions, offline", async () => {
  const old = "a1".repeat(16);
  const staged = "a2".repeat(16);
  const fresh = "a3".repeat(16);
  const foreign = "a4".repeat(16);
  const elsewhere = "a5".repeat(16);
  const delivered = "a6".repeat(16);
  const unlinked = "a7".repeat(16);
  const personal = "a8".repeat(16);
  const legacy = { city, viewer: me, job: "old-job", owner: city };
  const receipts = [
    { ...legacy, recap: old },
    { ...legacy, recap: staged, pending: true },
    { ...legacy, recap: fresh, owner: me, version: fresh },
    { ...legacy, recap: foreign, viewer: "did:zu:someone" },
    { ...legacy, recap: elsewhere, city: "did:zu:elsewhere" },
    { ...legacy, recap: delivered },
    { ...legacy, recap: personal, owner: me },
  ];
  const key = (recap: string) => `recap-${recap}-en`;
  const seed = (id: string, extra: ValueMap = {}) => ({
    id,
    format: "article",
    title: "A title I edited by hand",
    updatedAt: now,
    caption: "",
    tag: "",
    channel: "",
    insDark: false,
    pinned: false,
    segments: [],
    targets: [],
    from,
    ...extra,
  });
  const direct = `demos-${"ab".repeat(16)}`;
  const keep = [
    seed("my-own"),
    seed(key(fresh)),
    seed(key(foreign)),
    seed(key(elsewhere)),
    seed(key(unlinked)),
    seed(key(delivered), { submitted: true }),
    seed(`recap-${delivered}-zh-Hans`, { outcomes: [{ state: "partial", sent: 1, platform: "x", account: "writer", owner: "me" }] }),
  ];
  const device = start(
    {
      ...postApp,
      apply(ctx: PostCtx) {
        for (const receipt of receipts) void ctx.data.write("post/slot", `recap-${receipt.recap}`, receipt);
        void ctx.data.write("post/slot", "prefs", { times: ["16:00"] });
        for (const item of [
          ...keep,
          seed(direct),
          seed(key(personal)),
          seed(key(old)),
          seed(`recap-${old}-story`, { scheduledAt: now + 3000, submitted: false }),
          seed(key(staged)),
        ])
          void ctx.data.write("post/draft", item.id, item);
        postApp.apply(ctx);
      },
    },
    { city, me, now, offline: true },
  );
  try {
    const model = drivePost(device.model<PostModel>("post"));
    await device.settle();
    const drafts = async () => (await device.ctx.data.read("post/draft")).map((d) => d.key).sort();
    const retained = keep.map((d) => d.id);
    expect(await drafts()).toEqual([...retained, direct].sort());
    expect((await device.ctx.data.read("post/slot")).map((r) => r.key).sort()).toEqual(
      ["prefs", ...[fresh, foreign, elsewhere, delivered].map((k) => `recap-${k}`)].sort(),
    );
    const current = () => model.sources.studio.getSnapshot().drafts.map((d) => d.id);
    expect(current()).toContain(key(fresh));
    expect(current()).not.toContain(key(old));
    expect(current()).toContain(direct);
    const incoming = `demos-${"cd".repeat(16)}`;
    await device.ctx.data.write(
      "post/draft",
      incoming,
      seed(incoming, { blocks: [{ id: "photo", kind: "image", media: { cid, mime: "image/jpeg" } }] }),
    );
    await model.commands.syncRecaps.run({});
    expect(current()).toContain(incoming);
    expect(model.sources.studio.getSnapshot().drafts.find((d) => d.id === incoming)?.blocks?.[0]?.media?.cid).toBe(cid);
    await device.ctx.data.remove("post/draft", incoming);
    await device.ctx.data.remove("post/draft", direct);
    await model.commands.syncRecaps.run({});
    expect(current()).not.toContain(direct);
    expect(await drafts()).toEqual(retained.sort());
    expect(device.records("post/note")).toEqual([]);
  } finally {
    device.dispose();
  }
});

function checkBridge(snapshot: PostSnapshot) {
  const lead = `recap-${id}-zh-Hans`;
  const edited = `recap-${id}-en`;
  const payload = buildZuPostCityPayload(snapshot);
  expect(payload.drafts).toHaveLength(2);
  expect(payload.drafts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: lead, lang: "zh-Hans", pairedDraftId: edited, eventId: event, fromRefs: from }),
      expect.objectContaining({ id: edited, lang: "en", pairedDraftId: lead, eventId: event, fromRefs: from }),
    ]),
  );
  return { lead, edited };
}

test("an older recap with a distinct opening photo arrives with a cover, preserving explicit inline choices", async () => {
  const hero = { kind: "image", cid: "portrait", caption: "Opening scene" };
  const source = { ...recap, pictures: [...recap.pictures, { cid: hero.cid, ref: from[0], mime: "image/jpeg", size: 240 }] };
  const delivery = viewOf(comms, {
    trigger: { manual: true, recap: source },
    deliverables: [draft("en", [hero, ...storyEn]), draft("zh-Hans", [{ ...hero, cover: false }, ...storyZh])],
  });
  const { device, snapshot } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : delivery));
  await device.settle();
  const { drafts } = buildZuPostCityPayload(snapshot());
  const english = drafts.find((d) => d.lang === "en");
  const chinese = drafts.find((d) => d.lang === "zh-Hans");
  expect(english?.articleBlocks?.[0]).toMatchObject({ kind: "image", cover: true, assetCids: ["portrait"] });
  expect(english?.articleBlocks?.at(-1)).toMatchObject({ kind: "image", assetCids: [cid] });
  expect(chinese?.articleBlocks?.some((b) => b.cover)).toBe(false);
  device.dispose();
});

test("both bilingual recap editions keep a distinct cover and full source text from the inbox through an editor save and ZuPost", async () => {
  const cover = { kind: "image", cid: "banner", cover: true, caption: "Cover by Artist" };
  const opening = { kind: "image", cid, caption: "Opening photo", timeLabel: "0:02" };
  const source = { ...recap, pictures: [...recap.pictures, { cid: cover.cid, ref: from[0], mime: "image/jpeg", size: 500 }] };
  const link = "https://example.org/archive?session=2";
  const chapters = Array.from({ length: 357 }, (_, i) => ({
    kind: "paragraph",
    text: `Section ${i}. ${"A paragraph of the talk. ".repeat(3)}`,
    timeLabel: `${i}:15`,
  }));
  const closing = { kind: "quote", text: `The last question. ${link}`, cite: "Speaker", timeLabel: "357:15" };
  const delivery = viewOf(comms, {
    trigger: { manual: true, recap: source },
    deliverables: [
      draft("zh-Hans", [opening, cover, { kind: "paragraph", text: `中文精编长文。 ${link}` }]),
      draft("en", [cover, opening, ...chapters, closing]),
    ],
  });
  const { device, model, drafts, snapshot } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : delivery));
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const { edited } = checkBridge(snapshot());
  const english = drafts().find((d) => d.id === edited);
  if (!english) throw new Error("Missing English edition");
  expect(english.blocks).toHaveLength(360);
  const doc = blocksToTiptapDoc(english.blocks);
  const blocks = tiptapDocToBlocks(doc, now, english.blocks);
  const credits = { creator: [{ name: "Speaker" }], creditText: "Photos by Artist" };
  await model.saveDraft({ ...english, ...credits, title: "Reviewed", blocks });
  doc.content?.unshift({ type: "paragraph", content: [{ type: "text", text: "New introduction" }] });
  const oversize = tiptapDocToBlocks(doc, now, blocks);
  expect(await model.commands.update.run({ id: edited, blocks: oversize })).toMatchObject({ ok: false });
  const saved = (await DraftStore.list(device.ctx.data)).find((item) => item.key === edited);
  if (!saved) throw new Error("Missing saved edition");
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
      slide: 3,
    });
    expect(article.articleBlocks?.[1]).not.toHaveProperty("timeLabel");
    expect(article.articleBlocks?.[1]).not.toHaveProperty("cover");
    expect(article.assets?.[0]).toMatchObject({ cid: "banner", fromRef: from[0], alt: cover.caption });
    expect(article.plainText).toContain(link);
  }
  const outgoing = payload.drafts.find((d) => d.id === edited);
  expect(outgoing).toMatchObject({ ...credits, title: "Reviewed", lang: "en" });
  expect(outgoing?.articleBlocks).toHaveLength(360);
  expect(outgoing?.articleBlocks?.at(-1)).toEqual({ kind: "quote", text: closing.text, cite: closing.cite });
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
      demos: async (method) => (method === "threads-list" ? { threads: [comms] } : finished),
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
  const view = viewOf(comms, {
    trigger: { manual: true, recap: source },
    deliverables: finished.deliverables,
    messages: [
      {
        seq: 1,
        eventSeq: 1,
        messageId: "msg_1",
        threadId: comms.threadId,
        role: "user",
        createdAt: now,
        blocksJson: JSON.stringify([{ kind: "text", text: "stale entry" }]),
      },
    ],
  });
  const { device, drafts, snapshot } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : view));
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  for (const draft of buildZuPostCityPayload(snapshot()).drafts) {
    expect(draft.fromRefs).toEqual([latestRef]);
    expect(draft.assets).toMatchObject([{ cid, fromRef: latestRef, mime: "image/webp", size: 123 }]);
  }
});

test.each(["{}", JSON.stringify({ manual: true, recap: { ...recap, pictures: [{ ...recap.pictures[0], cid: "replacement" }] } })])(
  "does not recover withdrawn media from an older routine snapshot (%#)",
  async (data) => {
    const view = viewOf(comms, {
      trigger: data,
      deliverables: finished.deliverables,
    });
    const { device, drafts } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : view));
    await device.settle();
    expect(device.calls.some((c) => c.call === "threads-get")).toBe(true);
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
      demos: async (method) => (method === "threads-list" ? { threads: [comms] } : finished),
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
  const edition = model.sources.studio.getSnapshot().drafts.find((draft) => draft.id.endsWith("-en"));
  if (!edition) throw new Error("Missing English edition");
  await model.saveDraft({ ...edition, targets: [{ platform: "bsky", owner: "me", account: "writer" }] });
  const invalid = { ok: false, error: { code: "invalid", field: "targets", messageKey: "Choose a platform that supports articles." } };
  expect(await model.commands.publish.run({ id: edition.id })).toMatchObject(invalid);
  expect(await model.commands.schedule.run({ id: edition.id, runAt: now + 60_000 })).toMatchObject(invalid);
  expect(device.calls.some((c) => c.call === "publish" || c.call === "schedule")).toBe(false);
});

test("an editor’s own ad hoc recap arrives as one linked, unscheduled ZuPost pair", async () => {
  const { device, model, drafts, snapshot } = editorial(async (method, input) => {
    if (method === "threads-list" && input.owner === me) return { threads: [comms] };
    if (method === "threads-get" && input.threadId === comms.threadId) return finished;
    throw new Error(method);
  });
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(device.calls.map((c) => c.call)).toEqual(["threads-list", "threads-get"]);
  const { lead } = checkBridge(snapshot());
  expect(await model.commands.syncRecaps.run({ job: comms.threadId })).toEqual({ ok: true, data: { draftId: lead } });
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
    if (method === "threads-list") return { threads: older ? [] : [summary] };
    if (method === "threads-get") return detail;
    throw new Error(method);
  };
  const device = start(postApp, { city, me, now, roles: coordinator ? ["coordinator"] : [], residents: [me], services: { demos: agent } });
  const model = drivePost(device.model<PostModel>("post"));
  return { device, model, calls, drafts: () => model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-")) };
}

test("a new bilingual recap opens the Chinese edition first and preserves slides and explicit language choices", async () => {
  const pictures = [1, 2].map((slide) => ({ ...recap.pictures[0], slide }));
  const zhBlocks = [
    { kind: "image", cid, slide: 1, caption: "开场幻灯片" },
    { kind: "paragraph", text: "第一部分介绍原理。", timeLabel: "0:02", slide: 1 },
    { kind: "image", cid, slide: 2, caption: "实验数据" },
    { kind: "paragraph", text: "第二部分展示数据。", timeLabel: "0:15", slide: 2 },
  ];
  const { model, device, drafts } = setup(
    viewOf(summary, {
      trigger: { manual: true, recap: { ...recap, pictures, slideCount: 160 } },
      deliverables: [draft("en", storyEn), draft("zh-Hans", zhBlocks)],
    }),
  );
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const zh = drafts().find((d) => d.id === `recap-${id}-zh-Hans`);
  const en = drafts().find((d) => d.id === `recap-${id}-en`);
  if (!zh || !en) throw new Error("Missing bilingual pair");
  expect(zh).toMatchObject({ id: `recap-${id}-zh-Hans`, lang: "zh-Hans", targets: [] });
  expect(en).toMatchObject({ id: `recap-${id}-en`, lang: "en", targets: [] });
  const listed = await model.commands.list.run({});
  if (!listed.ok) throw new Error("Missing language editions");
  for (const { id, lang } of [zh, en]) {
    const identity = { id, lang, workKind: "recap", format: "article" };
    expect(listed.data.drafts).toContainEqual(expect.objectContaining(identity));
    expect(await model.commands.show.run({ id })).toMatchObject({ ok: true, data: identity });
  }
  expect(zh.blocks?.map((b) => b.slide)).toEqual([1, 1, 2, 2]);
  expect(zh.blocks?.[2]?.media).toMatchObject({ cid, fromRef: from[1] });
  const roundtrip = tiptapDocToBlocks(blocksToTiptapDoc(zh.blocks), now, zh.blocks);
  expect(roundtrip[1]).toMatchObject({ text: "第一部分介绍原理。", timeLabel: "0:02", slide: 1 });
  await model.saveDraft({ ...zh, title: "修订版中文稿", blocks: roundtrip });
  const saved = drafts().find((d) => d.id === zh.id);
  if (!saved) throw new Error("Missing saved draft");
  expect(hydrateDraft(storedDraft(saved))).toMatchObject({ lang: "zh-Hans", title: "修订版中文稿" });
  const select = (edition?: string) => model.commands.syncRecaps.run({ job: summary.threadId, ...(edition ? { edition } : {}) });
  expect(await select()).toEqual({ ok: true, data: { draftId: zh.id } });
  expect(await select("zh-Hans")).toEqual({ ok: true, data: { draftId: zh.id } });
  expect(await select("en")).toEqual({ ok: true, data: { draftId: en.id } });
  await model.deleteDraft(en.id);
  expect(await select("en")).toEqual({ ok: true, data: {} });
  expect(await select()).toEqual({ ok: true, data: { draftId: zh.id } });
  expect(drafts()).toHaveLength(1);
});

test("imports a completed personal recap once as two editable, unscheduled bilingual drafts without replacing human changes", async () => {
  const { device, model, calls, drafts } = setup(complete);
  await device.settle();
  await Promise.all([model.refreshConnections(), model.refreshConnections()]);
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const lead = drafts().find((d) => d.id.endsWith("-zh-Hans"));
  const english = drafts().find((d) => d.id.endsWith("-en"));
  expect(lead).toMatchObject({
    id: `recap-${id}-zh-Hans`,
    lang: "zh-Hans",
    event,
    from,
    targets: [],
    format: "article",
    blocks: [storyZh[0], { kind: "image", caption: "图书馆入口", media: { cid, origin: "archive", fromRef: from[1], mime: "image/png" } }],
  });
  expect(english).toMatchObject({
    id: `recap-${id}-en`,
    lang: "en",
    event,
    from,
    targets: [],
    blocks: [storyEn[0], { kind: "image", caption: "At the door", media: { cid, origin: "archive", fromRef: from[1], mime: "image/png" } }],
  });
  expect(drafts().some((d) => d.scheduledAt || d.submitted)).toBe(false);
  expect(calls.filter((c) => c === "threads-get")).toHaveLength(1);
  if (!lead || !english) throw new Error("Missing pair");
  await model.saveDraft({ ...lead, title: "Reviewed by the coordinator" });
  await model.deleteDraft(english.id);
  await model.refreshConnections();
  expect(drafts().map((d) => d.title)).toEqual(["Reviewed by the coordinator"]);
  expect(calls.every((c) => ["threads-list", "threads-get"].includes(c))).toBe(true);
  expect(
    device.calls
      .filter((c) => c.call === "threads-list")
      .map((c) => c.input.owner)
      .sort(),
  ).toEqual([me]);
  expect(await model.commands.syncRecaps.run({ job: summary.threadId })).toMatchObject({ ok: true, data: { draftId: lead.id } });
  await model.deleteDraft(lead.id);
  expect(await model.commands.syncRecaps.run({ job: summary.threadId })).toEqual({ ok: true, data: {} });
  expect(drafts()).toHaveLength(0);
});

test.each([
  viewOf(summary, { ownerDid: "did:zu:another", trigger: { manual: true, recap }, deliverables: complete.deliverables }),
  viewOf(summary, { state: "stopped", trigger: { manual: true, recap }, deliverables: complete.deliverables }),
  viewOf(summary, { deliverables: complete.deliverables }),
  { ...complete, deliverables: [] },
  { ...complete, deliverables: [draft("en", storyEn), draft("en", storyEn)] },
  {
    ...complete,
    deliverables: [
      draft("en", [
        { kind: "paragraph", text: "Unrelated" },
        { kind: "image", cid: "foreign" },
      ]),
      draft("zh-Hans", storyZh),
    ],
  },
])("ignores invalid, incomplete and unverified deliveries (%#)", async (snapshot) => {
  const { device, model, drafts } = setup(snapshot);
  await device.settle();
  await model.refreshConnections();
  expect(drafts()).toHaveLength(0);
});

test("opens an explicitly requested personal result outside the recent chat window", async () => {
  const { device, model, drafts } = setup(complete, true, true);
  await device.settle();
  await model.refreshConnections();
  expect(drafts()).toEqual([]);
  expect(await model.commands.syncRecaps.run({ job: summary.threadId, wait: true })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-zh-Hans` },
  });
  await model.deleteDraft(`recap-${id}-zh-Hans`);
  expect(await model.commands.syncRecaps.run({ job: summary.threadId })).toMatchObject({
    ok: true,
    data: { draftId: `recap-${id}-en` },
  });
  expect(await model.commands.syncRecaps.run({ job: "other" })).toEqual({ ok: true, data: {} });
});

test("a disconnected host never blocks the local editor or a direct link", async () => {
  let release: () => void = () => {};
  const remote = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent: FakeService = async (method) => {
    if (method === "threads-list") return { threads: [summary] };
    await remote;
    return complete;
  };
  const device = start(postApp, { city, me, now, roles: ["coordinator"], residents: [me], services: { demos: agent } });
  const model = drivePost(device.model<PostModel>("post"));
  try {
    await device.settle();
    expect(await model.commands.syncRecaps.run({ job: summary.threadId })).toEqual({ ok: true, data: {} });
    expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(0);
  } finally {
    release();
  }
  await vi.waitFor(() => expect(model.sources.studio.getSnapshot().drafts.filter((d) => d.id.startsWith("recap-"))).toHaveLength(2));
});

test.each([true, false])("neither scans nor imports retired city jobs, even from a direct link (coordinator %s)", async (coordinator) => {
  const { device, drafts, model } = editorial(async (method) => {
    if (method === "threads-list") return { threads: [{ ...comms, ownerDid: city }] };
    return viewOf(comms, { ownerDid: city, trigger: { manual: true, recap }, deliverables: finished.deliverables });
  }, coordinator);
  await device.settle();
  expect(device.calls.map((c) => [c.call, c.input.owner])).toEqual([["threads-list", me]]);
  expect(await model.commands.syncRecaps.run({ job: comms.threadId, wait: true })).toEqual({ ok: true, data: {} });
  expect(drafts()).toEqual([]);
  expect(await device.ctx.data.read("post/slot")).toEqual([]);
});

test("a job link outside the latest 100 works despite an empty previous scan", async () => {
  const { device, model, drafts } = editorial(async (method, input) => {
    if (method === "threads-list") return { threads: [] };
    if (method === "threads-get" && input.threadId === comms.threadId) return finished;
    throw new Error(method);
  });
  await device.settle();
  await Promise.all([model.commands.syncRecaps.run({ job: comms.threadId }), model.commands.syncRecaps.run({ job: comms.threadId })]);
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  expect(device.calls.filter((c) => c.call === "threads-get")).toHaveLength(1);
  expect(await model.commands.syncRecaps.run({ job: comms.threadId })).toMatchObject({ data: { draftId: `recap-${id}-zh-Hans` } });
  device.as("did:zu:other", []);
  expect(drafts()).toEqual([]);
});

test("new completions become visible and a retried job cannot replace edits or restore a deleted edition", async () => {
  let job = "";
  const { device, model, drafts } = editorial(async (method) => {
    if (method === "threads-list") return { threads: job ? [{ ...comms, threadId: job }] : [] };
    if (method === "threads-get") return { ...finished, thread: { ...finished.thread, threadId: job } };
    throw new Error(method);
  });
  await device.settle();
  job = comms.threadId;
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
  const lead = drafts().find((d) => d.id.endsWith("-zh-Hans"));
  if (!lead) throw new Error("Missing zh-Hans edition");
  await model.saveDraft({ ...lead, title: "Cut by the editor" });
  await model.deleteDraft(`recap-${id}-en`);
  job = "another-attempt";
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(async () => expect(await model.commands.syncRecaps.run({ job })).toMatchObject({ data: { draftId: lead.id } }));
  expect(drafts().map((d) => d.title)).toEqual(["Cut by the editor"]);
  expect(device.calls.filter((c) => c.call === "threads-get")).toHaveLength(2);
});

test.each([
  viewOf(comms, { ownerDid: city, trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { ownerDid: "did:zu:someone", trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { botId: "other-bot", trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { state: "waiting_input", trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { state: "running", trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { threadId: "another", trigger: { manual: true, recap }, deliverables: finished.deliverables }),
  viewOf(comms, { deliverables: finished.deliverables }),
  viewOf(comms, { trigger: { recap }, deliverables: finished.deliverables }),
  viewOf(comms, { trigger: { manual: true, recap }, deliverables: [] }),
])("keeps unrelated, hidden or incomplete results out of personal Post (%#)", async (candidate) => {
  const { device, drafts } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : candidate));
  await device.settle();
  expect(device.calls.some((c) => c.call === "threads-get")).toBe(true);
  expect(drafts()).toHaveLength(0);
});

test.each([true, false])("only verified automatic drafts reach the owner's Post without a chat request (%s)", async (verified) => {
  const source = { ...recap, reviewOnly: true };
  const { device, drafts } = editorial(
    async (method) =>
      method === "threads-list"
        ? { threads: [comms] }
        : viewOf(comms, {
            trigger: {
              manual: false,
              draftRule: "rtn_test",
              draftFilter: "*",
              schedule: "draft-event:0:zh-Hans:-:3",
              recap: source,
            },
            verified,
            deliverables: [draft("zh-Hans", storyZh)],
          }),
    true,
  );
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  await device.settle();
  expect(drafts()).toHaveLength(verified ? 1 : 0);
  const rows = await device.ctx.data.read("post/slot");
  const signature = recapBlockId(JSON.stringify(["rtn_test", "*", "draft-event:0:zh-Hans:-:3"]));
  expect(rows.filter((r) => r.value.autoBot === comms.botId && r.value.autoRule === signature)).toHaveLength(verified ? 1 : 0);
  device.dispose();
});

test("different personal rules for one event cannot overwrite another assistant's draft", async () => {
  const threads = [comms, { ...comms, threadId: "another", botId: "another-bot" }];
  const { device, drafts } = editorial(async (method, input) => {
    if (method === "threads-list") return { threads };
    const thread = threads.find((t) => t.threadId === input.threadId) ?? comms;
    return viewOf(thread, {
      trigger: {
        manual: false,
        draftRule: thread.threadId,
        draftFilter: "*",
        schedule: "draft-event:0:zh-Hans:-:3",
        recap: { ...recap, reviewOnly: true },
      },
      verified: true,
      deliverables: [draft("zh-Hans", storyZh)],
    });
  }, true);
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  await device.settle();
  expect(drafts()).toHaveLength(2);
  expect(new Set(drafts().map((d) => d.id)).size).toBe(2);
  device.dispose();
});

test("rechecks the saved personal article, updates its photos and retains an edited title across source revisions", async () => {
  const { device, model, drafts } = editorial(async (method, input) => {
    if (method === "threads-list") return { threads: [] };
    if (method !== "threads-get") return { routines: [] };
    const revision = input.threadId === "revised";
    const source = revision ? { ...recap, id: "be".repeat(16), from: [...from, `${me}~photo`] } : recap;
    return viewOf(comms, {
      threadId: String(input.threadId),
      updatedAt: now + (revision ? 500 : 0),
      trigger: { manual: true, recap: source },
      deliverables: [
        draft(
          "zh-Hans",
          revision ? storyZh.map((block) => (block.kind === "image" ? { ...block, caption: "补传的原图" } : block)) : storyZh,
        ),
      ],
    });
  }, true);
  await device.settle();
  const first = await model.commands.syncRecaps.run({ job: "first", wait: true });
  expect(first).toMatchObject({ ok: true, data: { draftId: `recap-${id}-zh-Hans` } });
  const original = drafts()[0];
  if (!original) throw new Error("Missing draft");
  await model.saveDraft({ ...original, title: "Edited locally" });
  expect(await model.commands.syncRecaps.run({ job: "revised", wait: true })).toEqual(first);
  expect(drafts()).toHaveLength(1);
  expect(drafts()[0]).toMatchObject({ id: original.id, title: "Edited locally", blocks: [storyZh[0], { caption: "补传的原图" }] });
  expect(await model.commands.syncRecaps.run({ job: "first", wait: true })).toEqual(first);
  device.dispose();
});

test("a guarded Post read requires the viewer’s own settled receipt even for a coordinator", async () => {
  const personal = { owner: me, city, viewer: me, version: id, job: "current", retries: ["previous"] };
  const receipts = [
    personal,
    { ...personal, owner: city },
    { ...personal, city: "did:zu:elsewhere" },
    { ...personal, viewer: "did:zu:elsewhere" },
    { ...personal, pending: true },
  ].map((receipt, i) => ({ ...receipt, recap: `a${i}`.repeat(16) }));
  const key = (recap: string) => `recap-${recap}-en`;
  const device = start(
    {
      ...postApp,
      apply(ctx: PostCtx) {
        for (const receipt of receipts) {
          void ctx.data.write("post/slot", `recap-${receipt.recap}`, receipt);
          void ctx.data.write("post/draft", key(receipt.recap), {
            id: key(receipt.recap),
            format: "article",
            lang: "en",
            title: "A title",
            updatedAt: now,
            caption: "",
            tag: "",
            channel: "",
            insDark: false,
            pinned: false,
            segments: [],
            targets: [],
            from,
          });
        }
        postApp.apply(ctx);
      },
    },
    { city, me, now, roles: ["coordinator"], offline: true },
  );
  try {
    await device.settle();
    const { show } = device.model<PostModel>("post").commands;
    const request = { id: key("a0".repeat(16)), recapJob: "current", recapVersion: id };
    const missing = { ok: false, error: { code: "not_found" } };
    expect(await show.run(request)).toMatchObject({ ok: true, data: { ...request, lang: "en" } });
    expect(await show.run({ ...request, recapJob: "previous" })).toMatchObject(missing);
    expect(await show.run({ ...request, recapVersion: "dd".repeat(16) })).toMatchObject(missing);
    expect(await show.run({ id: request.id, recapJob: "current" })).toMatchObject(missing);
    expect(await show.run({ id: request.id, recapVersion: id })).toMatchObject(missing);
    expect(await show.run({ id: key("a1".repeat(16)) })).toMatchObject({ ok: true });
    for (const r of receipts.slice(1)) expect(await show.run({ ...request, id: key(r.recap) })).toMatchObject(missing);
  } finally {
    device.dispose();
  }
});

function personalRevisions() {
  return editorial(async (method, input) => {
    if (method !== "threads-get") return method === "threads-list" ? { threads: [] } : { routines: [] };
    const changed = input.threadId === "updated";
    const source = { ...recap, reviewOnly: true, id: changed ? "ab".repeat(16) : id };
    return viewOf(comms, {
      threadId: String(input.threadId),
      trigger: { manual: true, recap: source },
      verified: input.threadId !== "unverified",
      deliverables: [{ ...draft("zh-Hans", storyZh), title: changed ? "Revision" : "Original" }],
    });
  }, true);
}

test("a scheduled article keeps its receipt until the new personal revision can be saved", async () => {
  const { device, model, drafts } = personalRevisions();
  await device.settle();
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  const receive = (job: string) => model.commands.syncRecaps.run({ job, wait: true });
  const first = await receive("start");
  const article = drafts()[0];
  if (!article) throw new Error("Missing saved article");
  const read = (recapJob: string, recapVersion: string) => model.commands.show.run({ id: article.id, recapJob, recapVersion });
  const scheduledAt = now + 60_000;
  await model.saveDraft({ ...article, scheduledAt });
  expect(drafts()[0]?.scheduledAt).toBe(scheduledAt);
  const blocked = await receive("updated");
  expect(drafts()[0]).toMatchObject({ title: "Original", scheduledAt });
  expect(await read("updated", "ab".repeat(16))).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(blocked).toEqual({ ok: true, data: {} });
  expect(await read("start", id)).toMatchObject({ ok: true });
  await model.unscheduleDraft(article.id);
  expect(await receive("updated")).toEqual(first);
  expect(drafts().map((d) => d.title)).toEqual(["Revision"]);
  expect(await read("updated", "ab".repeat(16))).toMatchObject({ ok: true });
  device.dispose();
});

test.each(["keep", "apply"] as const)("verifies actual images and resolves a personal revision only by choice (%s)", async (choice) => {
  const { device, model, drafts, snapshot } = personalRevisions();
  await device.settle();
  const receive = (job: string) => model.commands.syncRecaps.run({ job, wait: true });
  expect(await receive("start")).toEqual({ ok: true, data: {} });
  expect(drafts()).toHaveLength(0);
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  expect(await receive("unverified")).toEqual({ ok: true, data: {} });
  const first = await receive("start");
  const draft1 = drafts()[0];
  if (!draft1) throw new Error("Missing saved article");
  expect(first).toMatchObject({ data: { draftId: draft1.id } });
  await model.saveDraft({ ...draft1, title: "My edit" });
  expect(await receive("updated")).toEqual(first);
  expect(drafts().map((d) => d.title)).toEqual(["My edit"]);
  const proposal = snapshot().revisions?.[0];
  if (!proposal) throw new Error("No revision to review");
  expect(proposal.proposed.title).toBe("Revision");
  const read = (recapJob: string, recapVersion: string) => model.commands.show.run({ id: draft1.id, recapJob, recapVersion });
  const revisedId = "ab".repeat(16);
  expect(await read("updated", revisedId)).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(await read("start", id)).toMatchObject({ ok: false, error: { code: "not_found" } });
  const choose = (base: string) => model.commands.syncRecaps.run({ job: "updated", decision: { choice, base } });
  expect((await choose("stale")).ok).toBe(false);
  expect(await choose(proposal.base)).toEqual(first);
  expect(await read("start", id)).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(await read("updated", revisedId)).toMatchObject({
    ok: true,
    data: { id: draft1.id, recapJob: "updated", recapVersion: revisedId, lang: "zh-Hans" },
  });
  expect(snapshot().revisions).toHaveLength(0);
  await receive("updated");
  expect(snapshot().revisions).toHaveLength(0);
  expect(drafts().map((d) => d.title)).toEqual([choice === "apply" ? "Revision" : "My edit"]);
  expect(drafts()[0]?.targets).toEqual([]);
  expect(drafts()[0]?.scheduledAt).toBeUndefined();
  device.dispose();
});

test("an explicit Recap keeps speakers, subtitle and the full introduction through an offline edit", async () => {
  const lead = "An opening supported by the recording. ".repeat(32).trim();
  const subtitle = "A library run by readers";
  const blocks = [storyEn[0], { kind: "image", cid, alt: "Two shelves with a map" }];
  const body = JSON.stringify({ workKind: "recap", lang: "en", subtitle, lead, speakers: ["Alice"], blocks });
  const { device, model, drafts } = setup({
    ...complete,
    deliverables: [{ ...draft("en", storyEn), body }, draft("zh-Hans", storyZh)],
  });
  try {
    await device.settle();
    await vi.waitFor(() => expect(drafts()).toHaveLength(2));
    const en = drafts().find((d) => d.lang === "en");
    if (!en) throw new Error("Missing Recap");
    const metadata = { workKind: "recap", creator: [{ name: "Alice", roleName: "Speaker" }], subtitle, lead, event, from };
    expect(en).toMatchObject(metadata);
    expect(en).not.toHaveProperty("contributor");
    expect(en.blocks?.[1]?.media?.alt).toBe("Two shelves with a map");
    expect(en.blocks?.[1]?.caption).toBeUndefined();
    const other = drafts().find((d) => d.lang === "zh-Hans");
    expect(other?.creator).toBeUndefined();
    expect(other?.subtitle).toBeUndefined();
    await model.saveDraft({ ...en, title: "An edited headline" });
    const row = (await DraftStore.list(device.ctx.data)).find((item) => item.key === en.id);
    if (!row) throw new Error("Missing saved Recap");
    expect(hydrateDraft(row.value)).toMatchObject({ ...metadata, title: "An edited headline" });
  } finally {
    device.dispose();
  }
});

test("a personal Recap keeps its emphasis through editor save, plain and rich export, and ZuPost", async () => {
  const text = "🌿先测量，再比较。\n<sample> & control";
  const marks = [
    [3, 5],
    [7, 9],
  ];
  const block = { kind: "paragraph", text, marks, html: "<strong>Wrong text</strong>" };
  const single = { ...finished, deliverables: [draft("zh-Hans", [block, storyZh[1]!])] };
  const { device, model, drafts, snapshot } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : single));
  try {
    await device.settle();
    await vi.waitFor(() => expect(drafts()).toHaveLength(1));
    const original = drafts()[0]!;
    const doc = blocksToTiptapDoc(original.blocks);
    expect(doc.content?.[0]?.content?.filter((n) => n.marks?.some((m) => m.type === "bold")).map((n) => n.text)).toEqual(["测量", "比较"]);
    await model.saveDraft({ ...original, blocks: tiptapDocToBlocks(doc, now, original.blocks) });
    const saved = (await DraftStore.list(device.ctx.data)).find((d) => d.key === original.id)!;
    const rich = articleToRichHtml(hydrateDraft(saved.value));
    expect(rich.html).toContain("🌿先<strong>测量</strong>，再<strong>比较</strong>。<br />&lt;sample&gt; &amp; control");
    expect(rich.markdown).toContain("🌿先**测量**，再**比较**。");
    expect(rich.plainText).toContain(text);
    expect(rich.plainText).not.toMatch(/\*\*|<strong>/);
    const outgoing = buildZuPostCityPayload(snapshot()).drafts.find((d) => d.id === original.id);
    expect(outgoing?.articleBlocks?.[0]).toEqual({ kind: "paragraph", text, marks });
  } finally {
    device.dispose();
  }
});

test.each([true, false])(
  "a requested independent personal draft keeps both job receipts on the same source (review %s)",
  async (reviewOnly) => {
    const { device, model, drafts } = editorial(async (method, input) => {
      if (method !== "threads-get") return method === "threads-list" ? { threads: [] } : { routines: [] };
      const keepOriginal = input.threadId === "rewrite";
      const data = JSON.stringify({ manual: true, recap: { ...recap, reviewOnly }, article: { language: "zh-Hans", keepOriginal } });
      return viewOf(comms, {
        threadId: String(input.threadId),
        trigger: data,
        verified: true,
        deliverables: [{ ...draft("zh-Hans", storyZh), title: keepOriginal ? "Rewrite" : "Original" }],
      });
    }, true);
    device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
    try {
      await device.settle();
      const receive = (job: string) => model.commands.syncRecaps.run({ job, wait: true });
      const first = await receive("first");
      const original = drafts()[0]!;
      const fresh = await receive("rewrite");
      expect(fresh).not.toEqual(first);
      expect(await receive("rewrite")).toEqual(fresh);
      expect(await receive("first")).toEqual(first);
      expect(drafts()).toHaveLength(2);
      expect(drafts()).toContainEqual(original);
      for (const draft of drafts()) {
        const recapJob = draft.id === original.id ? "first" : "rewrite";
        expect(await model.commands.show.run({ id: draft.id, recapJob, recapVersion: id })).toMatchObject({
          ok: true,
          data: { title: recapJob === "first" ? "Original" : "Rewrite", targets: [] },
        });
      }
    } finally {
      device.dispose();
    }
  },
);

test("a single-language ad hoc recap imports cleanly into Post", async () => {
  const single = { ...finished, deliverables: [draft("en", storyEn)] };
  const { device, drafts } = editorial(async (method) =>
    method === "threads-list" ? { threads: [{ ...comms, artifactCount: 1 }] } : single,
  );
  await device.settle();
  await vi.waitFor(() => expect(drafts()).toHaveLength(1));
  expect(drafts()[0]).toMatchObject({ id: `recap-${id}-en`, lang: "en" });
  device.dispose();
});

test("does not import across an account change while waiting for a result", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { device, drafts } = editorial(async (method) => {
    if (method === "threads-list") return { threads: [comms] };
    await waiting;
    return finished;
  });
  await device.settle();
  expect(device.calls.some((c) => c.call === "threads-get")).toBe(true);
  device.as("did:zu:someone", []);
  release();
  await device.settle();
  expect(drafts()).toHaveLength(0);
  expect((await device.ctx.data.read("post/draft")).filter((d) => d.key.startsWith("recap-"))).toEqual([]);
});

test("an interrupted local import stays out of ZuPost and resumes after the job leaves the recent window", async () => {
  let recent = true;
  const { device, model, snapshot, drafts } = editorial(async (method) => {
    if (method === "threads-list") return { threads: recent ? [comms] : [] };
    return finished;
  });
  const persist = device.ctx.data.write;
  const write = vi.spyOn(device.ctx.data, "write").mockImplementation(async (type, key, value) => {
    if (type === "post/draft" && key.endsWith("-zh-Hans")) throw new Error("Storage unavailable");
    await persist(type, key, value);
  });
  await device.settle();
  expect((await device.ctx.data.read("post/draft")).some((d) => d.key.endsWith("-en"))).toBe(true);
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
    if (method === "threads-list") return { threads: [{ ...comms, updatedAt }] };
    return updatedAt === now ? viewOf(comms, { deliverables: finished.deliverables }) : finished;
  });
  await device.settle();
  device.tick(60_000);
  await model.refreshConnections();
  await device.settle();
  expect(device.calls.filter((c) => c.call === "threads-get")).toHaveLength(1);
  updatedAt += 1;
  device.tick(60_000);
  await model.refreshConnections();
  await vi.waitFor(() => expect(drafts()).toHaveLength(2));
});

test("receipt retries preserve the source event, both editions and the external note key", async () => {
  const { device, model, snapshot, drafts } = editorial(async (method) => (method === "threads-list" ? { threads: [comms] } : finished));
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

test("only an untouched personal automatic draft can authorize an extension fill", async () => {
  const source = { ...recap, reviewOnly: true };
  const { device, drafts, snapshot, model } = editorial(
    async (method) =>
      method === "threads-list"
        ? { threads: [comms] }
        : viewOf(comms, {
            trigger: {
              manual: false,
              draftRule: "rtn_test",
              draftFilter: "*",
              schedule: "draft-event:0:zh-Hans:-:3",
              recap: source,
            },
            verified: true,
            deliverables: [draft("zh-Hans", storyZh)],
          }),
    true,
  );
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  try {
    await device.settle();
    const saved = drafts()[0];
    if (!saved) throw new Error("Missing automatic draft");
    const mapped = () => buildZuPostCityPayload(snapshot()).drafts.find((item) => item.id === saved.id);
    expect(mapped()).toMatchObject({
      autoFill: { bot: comms.botId, source: expect.any(String), received: now, revision: expect.stringMatching(/^[a-f0-9]{64}$/) },
      owner: "me",
      entityId: "me:" + me,
    });
    await model.saveDraft({ ...saved, title: "Edited by hand" });
    expect(mapped()).not.toHaveProperty("autoFill");
  } finally {
    device.dispose();
  }
});

test.each([
  { coordinator: true, verified: true, language: "zh-Hans", owner: me, allowed: true },
  { coordinator: true, verified: false, language: "zh-Hans", owner: me, allowed: false },
  { coordinator: false, verified: true, language: "zh-Hans", owner: me, allowed: false },
  { coordinator: true, verified: true, language: "en", owner: me, allowed: false },
  { coordinator: true, verified: true, language: "zh-Hans", owner: city, allowed: false },
])(
  "city editorial drafts need a verified personal handoff for the requested language (%#)",
  async ({ coordinator, verified, language, owner, allowed }) => {
    const source = { ...recap, reviewOnly: true, recordingParts: [{ cid: "audio", offset: 0 }] };
    const delivery = viewOf(comms, {
      ownerDid: owner,
      trigger: {
        manual: false,
        cityEditorial: true,
        article: { language, subtitleLanguages: [] },
        recap: source,
      },
      verified,
      deliverables: [draft("zh-Hans", storyZh)],
    });
    const { device, drafts, snapshot, model } = editorial(
      async (method) => (method === "threads-list" ? { threads: [comms] } : delivery),
      coordinator,
    );
    device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
    try {
      await device.settle();
      expect(drafts()).toEqual([]);
      const sync = () => model.commands.syncRecaps.run({ job: comms.threadId, wait: true });
      const imported = await sync();
      const mapped = () => buildZuPostCityPayload(snapshot()).drafts.find((d) => d.id === drafts()[0]?.id);
      if (!allowed) {
        expect(imported).toEqual({ ok: true, data: {} });
        expect(drafts()).toHaveLength(0);
        return;
      }
      const saved = drafts()[0];
      if (!saved) throw new Error("Expected a verified city handoff");
      expect(imported).toEqual({ ok: true, data: { draftId: saved.id } });
      expect(await sync()).toEqual(imported);
      expect(drafts()).toHaveLength(1);
      expect(saved.targets).toEqual([]);
      expect(saved.scheduledAt).toBeUndefined();
      expect(mapped()).toMatchObject({
        owner: "me",
        entityId: `me:${me}`,
        lang: language,
        eventId: event,
        autoFill: { bot: comms.botId, source: expect.stringMatching(/^[a-f0-9]{64}$/), received: now },
      });
      await model.saveDraft({ ...saved, from: [`${me}~another-take`] });
      expect(mapped()).not.toHaveProperty("autoFill");
      await model.saveDraft({ ...saved, title: "My edit" });
      expect(mapped()).not.toHaveProperty("autoFill");
      expect(device.records("post/note")).toEqual([]);
    } finally {
      device.dispose();
    }
  },
);

test("recap inbox reads thread.origin.verified via demos/threads-get with limit 0 without pulling transcript messages", async () => {
  const source = { ...recap, reviewOnly: true };
  const trigger = {
    manual: false,
    draftRule: "rtn_limit0",
    draftFilter: "*",
    schedule: "draft-event:0:zh-Hans:-:3",
    recap: source,
  };
  const getInputs: ValueMap[] = [];
  const { device, drafts } = editorial(async (method, input) => {
    if (method === "threads-list") return { threads: [comms, { ...comms, threadId: "unverified-job" }] };
    if (method === "threads-get") {
      getInputs.push(input);
      const verified = input.threadId === comms.threadId;
      return viewOf(comms, {
        threadId: String(input.threadId),
        trigger,
        verified,
        messages: [],
        deliverables: [draft("zh-Hans", storyZh)],
      });
    }
    throw new Error(`unexpected demos call: ${method}`);
  }, true);
  device.files.set(cid, { bytes: new Uint8Array(64), type: "image/png", state: "sent" });
  try {
    await device.settle();
    expect(device.calls.some((c) => c.call === "view" || c.call === "get")).toBe(false);
    expect(getInputs).toEqual([
      { threadId: comms.threadId, limit: 0 },
      { threadId: "unverified-job", limit: 0 },
    ]);
    expect(drafts()).toHaveLength(1);
    expect(drafts()[0]).toMatchObject({ lang: "zh-Hans", event, from });
  } finally {
    device.dispose();
  }
});
