import { checkUnit, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as postApp from "../src/index.ts";
import type { PostDraft, PostModel } from "../src/model.ts";
import { DraftSchema, hydrateDraft } from "../src/pod-store.ts";
import { receiptKey, withdrawStep } from "../src/studio.ts";
import { noteKeyOf, postNoteKeysUnit, postNotesUnit } from "../src/units.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 26, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const HOUR = 3_600_000;

interface Account {
  readonly id: string;
  readonly handle: string;
  readonly owner: "me" | "city";
}

interface Job {
  id: string;
  runAt: number;
  status: string;
  account?: string;
  owner: string;
  handle: string;
  posts: ValueMap[];
  items?: { id: string; url: string }[];
  url?: string;
  error?: string;
}

function fakeHost(platform: string, accounts: readonly Account[]) {
  const host = {
    accounts: [...accounts],
    jobs: [] as Job[],
    calls: [] as { call: string; input: ValueMap }[],
    down: false,
    refuseSchedule: false,
    publish: (posts: ValueMap[]): ValueMap => ({
      items: posts.map((_, i) => ({ id: `${platform}-${host.calls.length}-${i}`, url: `https://${platform}.example/${i}` })),
    }),
    service: async (call: string, input: ValueMap): Promise<ValueMap> => {
      host.calls.push({ call, input });
      if (host.down) throw new Error("cannot reach the city host");
      const mine = host.accounts.filter((a) => a.owner === "me");
      if (call === "state") {
        const first = mine[0];
        return {
          on: first !== undefined,
          broken: false,
          authKind: "oauth",
          queued: host.jobs.filter((j) => j.status === "queued").length,
          ...(first ? { account: { id: first.id, handle: first.handle, name: "Ada" } } : {}),
          accounts: host.accounts.map((a) => ({ id: a.id, handle: a.handle, name: "Ada", owner: a.owner, broken: false })),
        };
      }
      if (call === "publish") return host.publish(input.posts as ValueMap[]);
      if (call === "schedule") {
        if (host.refuseSchedule) throw new Error("x refused: too many scheduled posts queued");
        const account = host.accounts.find((a) => a.id === input.account);
        if (!account) throw new Error("name the account to use");
        host.jobs = host.jobs.filter((j) => !(j.id === input.id && (j.account ?? "") === account.id));
        host.jobs.push({
          id: String(input.id),
          runAt: Number(input.runAt),
          status: "queued",
          account: account.id,
          owner: account.owner,
          handle: account.handle,
          posts: input.posts as ValueMap[],
        });
        return { id: String(input.id), runAt: Number(input.runAt) };
      }
      if (call === "unschedule") {
        host.jobs = host.jobs.filter(
          (j) => !(j.id === input.id && j.status === "queued" && (input.account === undefined || (j.account ?? "") === input.account)),
        );
        return {};
      }
      if (call === "queue") {
        return {
          jobs: host.jobs.map((j) => ({
            id: j.id,
            runAt: j.runAt,
            preview: "",
            status: j.status,
            ...(j.account ? { account: j.account } : {}),
            ...(j.url ? { url: j.url } : {}),
            owner: j.owner,
            handle: j.handle,
            ...(j.items ? { items: j.items } : {}),
            ...(j.error ? { error: j.error } : {}),
            ...(j.status === "sent" || j.status === "partial" ? { posts: j.posts } : {}),
          })),
        };
      }
      return {};
    },
  };
  return host;
}

function run(job: Job | undefined, upTo?: number): void {
  if (!job) throw new Error("no such job");
  const n = upTo ?? job.posts.length;
  job.items = job.posts.slice(0, n).map((_, i) => ({ id: `${job.account}-${job.id}-${i}`, url: `https://x.example/${job.account}/${i}` }));
  job.status = n === job.posts.length ? "sent" : "partial";
  if (n < job.posts.length) job.error = "x rate limit reached (429); try again shortly";
}

const draftOf = (model: PostModel, id: string): PostDraft | undefined => model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);

test("two accounts on one platform: a draft picks both, each gets its own call, and the receipt names them", async () => {
  const x = fakeHost("x", [
    { id: "x-ada", handle: "ada_x", owner: "me" },
    { id: "x-zu", handle: "zuchiangmai", owner: "city" },
  ]);
  const device = start(postApp, { me: ADA, now: NOW, roles: ["coordinator"], services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const x0 = model.sources.studio.getSnapshot().platforms.find((p) => p.platform === "x");
  expect(x0?.accounts.map((a) => `${a.owner}:${a.handle}`)).toEqual(["me:ada_x", "city:zuchiangmai"]);
  const id = await model.createDraft("一份草稿发两个账号");
  expect(draftOf(model, id)?.targets).toEqual([{ platform: "x", owner: "me", account: "x-ada" }]);

  const draft = draftOf(model, id);
  if (!draft) throw new Error("missing draft");
  await model.saveDraft({
    ...draft,
    targets: [
      { platform: "x", owner: "me", account: "x-ada" },
      { platform: "x", owner: "city", account: "x-zu" },
    ],
  });
  device.tick(1_000);
  const res = await model.publishDraft({ draftId: id });
  expect(res).toMatchObject({ sentCount: 2, errors: [] });
  const published = x.calls.filter((c) => c.call === "publish").map((c) => ({ owner: c.input.owner, account: c.input.account }));
  expect(published).toEqual([
    { owner: undefined, account: "x-ada" },
    { owner: "city", account: "x-zu" },
  ]);
  await device.settle();
  expect(draftOf(model, id)).toBeUndefined();
  const note = model.sources.studio.getSnapshot().posted[0];
  expect(note?.receipts.map((r) => `${r.owner}:${r.handle}`)).toEqual(["me:ada_x", "city:zuchiangmai"]);

  await model.disconnectPlatform("x", { owner: "city", id: "x-zu" });
  expect(x.calls.at(-3)).toEqual({ call: "logout", input: { owner: "city", account: "x-zu" } });
});

test("a draft saved before accounts (its targets are platform names) goes to that platform's first own account", async () => {
  const legacy = {
    id: "old-draft",
    segments: [{ id: "s1", text: "升级前存下的草稿", media: [] }],
    targets: ["x", "garden"],
    channel: "zuzalu",
    insDark: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: NOW - HOUR,
  };
  if (!DraftSchema.is(legacy)) throw new Error("a draft saved before accounts no longer reads");
  const hydrated = hydrateDraft(legacy);
  expect(hydrated.targets).toEqual([{ platform: "x", owner: "me", account: "" }]);

  const x = fakeHost("x", [
    { id: "x-zu", handle: "zuchiangmai", owner: "city" },
    { id: "x-ada", handle: "ada_x", owner: "me" },
    { id: "x-ada2", handle: "ada_second", owner: "me" },
  ]);
  const device = start(postApp, { me: ADA, now: NOW, roles: ["coordinator"], services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const oldId = await model.createDraft("旧版本存下的草稿");
  await model.saveDraft({ ...hydrated, id: oldId });
  expect(device.kept.get(`post/draft\u0000${oldId}`)?.targets).toEqual(["x"]);

  const res = await model.publishDraft({ draftId: oldId });
  expect(res.sentCount).toBe(1);
  expect(x.calls.filter((c) => c.call === "publish").map((c) => c.input.account)).toEqual(["x-ada"]);
});

test("a thread that stopped midway keeps its draft, says where, and the posts that went out are never sent again", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  let stopAfter: number | undefined = 1;
  x.publish = (posts) => {
    const n = stopAfter ?? posts.length;
    const items = posts.slice(0, n).map((p, i) => ({ id: `x-${String(p.text)}-${i}`, url: `https://x.example/${i}` }));
    return n < posts.length ? { items, error: "x rate limit reached (429); try again shortly" } : { items };
  };
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const threadId = await model.createDraft(["第一条", "第二条", "第三条"], undefined, [{ platform: "x", owner: "me", account: "x-ada" }]);
  const first = await model.publishDraft({ draftId: threadId });
  expect(first.sentCount).toBe(1);
  expect(first.errors).toEqual(["X @ada_x: x rate limit reached (429); try again shortly"]);
  expect(draftOf(model, threadId)?.outcomes).toEqual([
    {
      platform: "x",
      owner: "me",
      account: "x-ada",
      state: "partial",
      sent: 1,
      total: 3,
      lastId: "x-第一条-0",
      error: "x rate limit reached (429); try again shortly",
    },
  ]);
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted[0]?.receipts.map((r) => r.id)).toEqual(["x-第一条-0"]);

  await model.scheduleDraft({ draftId: threadId, runAt: NOW + HOUR });
  expect(x.calls.filter((c) => c.call === "schedule")).toEqual([]);
  await model.unscheduleDraft(threadId);

  stopAfter = undefined;
  const second = await model.publishDraft({ draftId: threadId });
  expect(second).toMatchObject({ sentCount: 1, errors: [] });
  const pubCalls = x.calls.filter((c) => c.call === "publish");
  const sent = pubCalls.map((c) => (c.input.posts as ValueMap[]).map((p) => p.text));
  expect(sent).toEqual([
    ["第一条", "第二条", "第三条"],
    ["第二条", "第三条"],
  ]);
  expect(pubCalls[1]?.input.replyToId).toBe("x-第一条-0");
  expect(draftOf(model, "thread")).toBeUndefined();
});

test("read-back writes one receipt per job however often it runs and from a device that never held the draft", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const bsky = fakeHost("bsky", [{ id: "did:plc:ada", handle: "ada.bsky.social", owner: "me" }]);
  const services = { x: x.service, bsky: bsky.service };
  const device = start(postApp, { me: ADA, now: NOW, services });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const id = await model.createDraft(["定时发出的第一段", "第二段"]);
  const scheduled = await model.scheduleDraft({ draftId: id, runAt: NOW + HOUR });
  expect(scheduled).toEqual({ sentCount: 2, errors: [] });
  await device.settle();
  expect(draftOf(model, id)?.scheduledAt).toBe(NOW + HOUR);

  device.tick(2 * HOUR);
  run(x.jobs[0]);
  run(bsky.jobs[0]);
  await model.refreshConnections();
  await device.settle();
  expect(draftOf(model, id)).toBeUndefined();
  const notes = device.records("post/note");
  expect(notes).toHaveLength(1);
  const note = notes[0];
  expect(note?.header.key).toBe(receiptKey(id));
  expect(note?.header.at).toBe(NOW + HOUR);
  expect(note?.body).toEqual({
    text: "定时发出的第一段\n\n第二段",
    segments: ["定时发出的第一段", "第二段"],
    receipts: [
      { platform: "x", id: `x-ada-${id}-0`, url: "https://x.example/x-ada/0", handle: "ada_x", owner: "me" },
      {
        platform: "bsky",
        id: `did:plc:ada-${id}-0`,
        url: "https://x.example/did:plc:ada/0",
        handle: "ada.bsky.social",
        owner: "me",
      },
    ],
  });
  expect(model.sources.studio.getSnapshot().posted.map((n) => n.key)).toEqual([receiptKey(id)]);

  const cid = note?.cid.toString();
  await model.refreshConnections();
  await device.settle();
  expect(device.records("post/note").map((r) => r.cid.toString())).toEqual([cid]);

  const other = start(postApp, { me: ADA, now: NOW + 3 * HOUR, services });
  const otherModel = drivePost(other.model<PostModel>("post"));
  await other.settle();
  await otherModel.refreshConnections();
  await other.settle();
  const theirs = other.records("post/note");
  expect(theirs).toHaveLength(1);
  expect(theirs[0]?.header.key).toBe(note?.header.key);
  expect(theirs[0]?.header.at).toBe(note?.header.at);
  expect(theirs[0]?.body).toEqual(note?.body);

  const third = start(postApp, { me: ADA, now: NOW + 3 * HOUR, services });
  if (!note?.body) throw new Error("missing note");
  third.seed(ADA, { type: "post/note", key: note.header.key, to: CITY, at: Number(note.header.at), body: note.body });
  await third.settle();
  await drivePost(third.model<PostModel>("post")).refreshConnections();
  await third.settle();
  expect(third.records("post/note")).toHaveLength(1);
  expect(third.calls.filter((c) => c.call === "queue").length).toBeGreaterThan(0);
});

test("a receipt the person took down stays down: read-back neither brings it back nor writes it again", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const id = await model.createDraft("发出后又撤下的帖子");
  await model.scheduleDraft({ draftId: id, runAt: NOW + HOUR });
  await device.settle();
  device.tick(2 * HOUR);
  run(x.jobs[0]);
  await model.refreshConnections();
  await device.settle();
  const key = receiptKey(id);
  expect(model.sources.studio.getSnapshot().posted.map((n) => n.key)).toEqual([key]);

  await model.takeDownNote(key);
  await device.settle();
  const versions = async (): Promise<number> => (await device.ctx.store.query({ type: "post/note", key, all: true })).length;
  expect(await versions()).toBe(2);

  for (let i = 0; i < 2; i++) {
    device.tick(60_000);
    await model.refreshConnections();
    await device.settle();
  }
  expect(model.sources.studio.getSnapshot().posted).toEqual([]);
  expect(device.records("post/note")).toEqual([]);
  expect(await versions()).toBe(2);

  const all = await device.ctx.store.query({ to: CITY, all: true });
  const view = checkUnit(
    postNoteKeysUnit(CITY),
    all.filter((r) => r.header.type === "post/note"),
    all.filter((r) => r.header.type !== "post/note"),
  );
  expect(view).toEqual({ [noteKeyOf(ADA, key)]: "removed" });
});

test("a failed job keeps its draft in the queue with the reason; a partial one says after which post it stopped", async () => {
  const x = fakeHost("x", [
    { id: "x-ada", handle: "ada_x", owner: "me" },
    { id: "x-zu", handle: "zuchiangmai", owner: "city" },
  ]);
  const device = start(postApp, { me: ADA, now: NOW, roles: ["coordinator"], services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const bothId = await model.createDraft(["一", "二"], undefined, [
    { platform: "x", owner: "me", account: "x-ada" },
    { platform: "x", owner: "city", account: "x-zu" },
  ]);
  await model.scheduleDraft({ draftId: bothId, runAt: NOW + HOUR });
  await device.settle();
  expect(x.jobs.map((j) => `${j.owner}:${j.account}`)).toEqual(["me:x-ada", "city:x-zu"]);

  device.tick(2 * HOUR);
  const mine = x.jobs.find((j) => j.account === "x-ada");
  if (mine) Object.assign(mine, { status: "failed", error: "x refused the post: duplicate content" });
  run(
    x.jobs.find((j) => j.account === "x-zu"),
    1,
  );
  await model.refreshConnections();
  await device.settle();

  const draft = draftOf(model, bothId);
  expect(draft?.scheduledAt).toBe(NOW + HOUR);
  expect(draft?.outcomes).toEqual([
    { platform: "x", owner: "me", account: "x-ada", state: "failed", error: "x refused the post: duplicate content" },
    {
      platform: "x",
      owner: "city",
      account: "x-zu",
      state: "partial",
      sent: 1,
      total: 2,
      lastId: `x-zu-${bothId}-0`,
      error: "x rate limit reached (429); try again shortly",
    },
  ]);
  expect(model.sources.studio.getSnapshot().posted[0]?.receipts.map((r) => `${r.owner}:${r.handle}`)).toEqual(["city:zuchiangmai"]);

  const retry = await model.publishDraft({ draftId: bothId });
  expect(retry).toMatchObject({ sentCount: 2, errors: [] });
  const sent = x.calls
    .filter((c) => c.call === "publish")
    .map((c) => `${String(c.input.account)}:${(c.input.posts as ValueMap[]).map((p) => p.text).join("|")}`);
  expect(sent).toEqual(["x-ada:一|二", "x-zu:二"]);
  expect(draftOf(model, bothId)).toBeUndefined();
});

test("a schedule that never reached the host shows 未送达, is submitted again before its time, and flagged after", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const id = await model.createDraft("这条排期第一次没送到");
  x.refuseSchedule = true;
  const res = await model.scheduleDraft({ draftId: id, runAt: NOW + 2 * HOUR });
  expect(res.sentCount).toBe(0);
  expect(res.errors).toEqual(["X @ada_x: x refused: too many scheduled posts queued"]);
  await device.settle();
  expect(draftOf(model, id)?.scheduledAt).toBe(NOW + 2 * HOUR);
  expect(draftOf(model, id)?.outcomes?.map((o) => o.state)).toEqual(["undelivered"]);

  x.refuseSchedule = false;
  await model.refreshConnections();
  await device.settle();
  expect(x.jobs.map((j) => `${j.id}:${j.status}`)).toEqual([`${id}:queued`]);
  expect(draftOf(model, id)?.outcomes).toBeUndefined();

  x.refuseSchedule = true;
  await model.scheduleDraft({ draftId: id, runAt: NOW + 4 * HOUR });
  await device.settle();
  expect(draftOf(model, id)?.outcomes?.map((o) => o.state)).toEqual(["undelivered"]);
  expect(x.jobs.map((j) => j.runAt)).toEqual([NOW + 2 * HOUR]);
  x.refuseSchedule = false;
  await model.refreshConnections();
  await device.settle();
  expect(x.jobs.map((j) => j.runAt)).toEqual([NOW + 4 * HOUR]);
  expect(draftOf(model, id)?.outcomes).toBeUndefined();

  x.jobs = [];
  device.tick(5 * HOUR);
  await model.refreshConnections();
  await device.settle();
  expect(x.jobs).toEqual([]);
  expect(draftOf(model, id)?.outcomes?.map((o) => o.state)).toEqual(["missed"]);

  await model.scheduleDraft({ draftId: id, runAt: NOW + 6 * HOUR });
  expect(draftOf(model, id)?.outcomes).toBeUndefined();
});

test("with the host unreachable, read-back changes nothing and loses nothing", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const id = await model.createDraft("断网时排好的帖子");
  await model.scheduleDraft({ draftId: id, runAt: NOW + HOUR });
  await device.settle();
  run(x.jobs[0]);

  x.down = true;
  device.online(false);
  device.tick(2 * HOUR);
  const before = model.sources.studio.getSnapshot().drafts;
  await model.refreshConnections();
  await device.settle();
  expect(model.sources.studio.getSnapshot().drafts).toBe(before);
  expect(draftOf(model, id)?.scheduledAt).toBe(NOW + HOUR);
  expect(draftOf(model, id)?.outcomes).toBeUndefined();
  expect(device.records("post/note")).toEqual([]);

  x.down = false;
  device.online(true);
  await model.refreshConnections();
  await device.settle();
  expect(draftOf(model, id)).toBeUndefined();
  expect(device.records("post/note")).toHaveLength(1);
});

test("with the host unreachable, the accounts read before stay shown, with the reason the reading did not get through", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const xOf = () => model.sources.studio.getSnapshot().platforms.find((p) => p.platform === "x");
  expect(xOf()?.accounts.map((a) => a.handle)).toEqual(["ada_x"]);
  expect(xOf()?.trouble).toBeUndefined();

  x.down = true;
  device.online(false);
  await model.refreshConnections();
  await device.settle();
  expect(xOf()?.known).toBe(true);
  expect(xOf()?.accounts.map((a) => a.handle)).toEqual(["ada_x"]);
  expect(xOf()?.trouble).toBeTruthy();
  const inspect = () => unwrapOutcome(model.commands.accounts.run({ platform: "x" }));
  expect((await inspect()).platforms).toMatchObject([{ known: true, connected: true, trouble: xOf()?.trouble }]);

  x.down = false;
  device.online(true);
  await model.refreshConnections();
  await device.settle();
  expect(xOf()?.trouble).toBeUndefined();
  const refreshed = (await inspect()).platforms[0];
  expect(refreshed).toMatchObject({ known: true, connected: true });
  expect(refreshed).not.toHaveProperty("trouble");
});

test("postNotesUnit folds notes with and without the account on their receipts in any order", async () => {
  const device = start(postApp, { me: ADA, now: NOW });
  device.seed(ADA, {
    type: "post/note",
    key: "old",
    to: CITY,
    at: NOW - 2_000,
    body: { segments: ["旧回执"], receipts: [{ platform: "x", id: "1", url: "https://x.example/1" }] },
  });
  device.seed(ADA, {
    type: "post/note",
    key: "sched-a",
    to: CITY,
    at: NOW - 1_000,
    body: {
      segments: ["新回执"],
      receipts: [{ platform: "x", id: "2", url: "https://x.example/2", handle: "zuchiangmai", owner: "city" }],
    },
  });
  device.seed(ADA, { type: "notice/post", key: "other", to: CITY, at: NOW, body: { text: "unrelated" } });
  await device.settle();
  const all = await device.ctx.store.query({ to: CITY });
  checkUnit(
    postNotesUnit(CITY),
    all.filter((r) => r.header.type === "post/note"),
    all.filter((r) => r.header.type !== "post/note"),
  );
  const posted = drivePost(device.model<PostModel>("post")).sources.studio.getSnapshot().posted;
  expect(posted.map((n) => n.receipts[0])).toEqual([
    { platform: "x", id: "2", url: "https://x.example/2", handle: "zuchiangmai", owner: "city" },
    { platform: "x", id: "1", url: "https://x.example/1" },
  ]);
});

test("a draft that only sits in a time slot is never submitted, flagged, or sent by read-back", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const slot = await model.createDraft("还没写完的半成品", NOW + HOUR);
  const legacy = {
    id: "old-slot",
    segments: [{ id: "s1", text: "旧版本存下的时间槽草稿", media: [] }],
    targets: ["x"],
    channel: "zuzalu",
    insDark: false,
    caption: "",
    tag: "",
    pinned: false,
    updatedAt: NOW - HOUR,
    scheduledAt: NOW + 2 * HOUR,
  };
  if (!DraftSchema.is(legacy)) throw new Error("an older draft no longer reads");
  device.tick(1_000);
  const oldSlotId = await model.createDraft("旧版本存下的时间槽草稿", NOW + 2 * HOUR);
  await model.saveDraft({ ...hydrateDraft(legacy), id: oldSlotId });

  for (const step of [0, 3 * HOUR]) {
    device.tick(step);
    await model.refreshConnections();
    await device.settle();
  }
  expect(x.calls.filter((c) => c.call === "schedule" || c.call === "publish")).toEqual([]);
  expect(draftOf(model, slot)?.outcomes).toBeUndefined();
  expect(draftOf(model, oldSlotId)?.outcomes).toBeUndefined();
  expect(draftOf(model, slot)?.scheduledAt).toBe(NOW + HOUR);
});

test("a job the host sent before it kept items still gets its receipt from its link, and its draft leaves only then", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const linked = await model.createDraft("老主机发出的帖子");
  await model.scheduleDraft({ draftId: linked, runAt: NOW + HOUR });
  device.tick(1_000);
  const bare = await model.createDraft("没有留下链接的帖子");
  await model.scheduleDraft({ draftId: bare, runAt: NOW + HOUR });
  await device.settle();

  device.tick(2 * HOUR);
  for (const job of x.jobs) job.status = "sent";
  const first = x.jobs.find((j) => j.id === linked);
  if (first) first.url = "https://x.com/ada_x/status/1";
  await model.refreshConnections();
  await device.settle();

  expect(draftOf(model, linked)).toBeUndefined();
  const notes = model.sources.studio.getSnapshot().posted;
  expect(notes.map((n) => n.key)).toEqual([receiptKey(linked)]);
  expect(notes[0]?.receipts).toEqual([
    { platform: "x", id: "https://x.com/ada_x/status/1", url: "https://x.com/ada_x/status/1", handle: "ada_x", owner: "me" },
  ]);
  expect(draftOf(model, bare)?.scheduledAt).toBe(NOW + HOUR);
});

test("a job queued before accounts is cancelled with its draft, and changing the time leaves one job per account", async () => {
  const x = fakeHost("x", [
    { id: "x-ada", handle: "ada_x", owner: "me" },
    { id: "x-zu", handle: "zuchiangmai", owner: "city" },
  ]);
  const device = start(postApp, { me: ADA, now: NOW, roles: ["coordinator"], services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();

  const twoId = await model.createDraft(["连帖"], undefined, [
    { platform: "x", owner: "me", account: "x-ada" },
    { platform: "x", owner: "city", account: "x-zu" },
  ]);
  await model.scheduleDraft({ draftId: twoId, runAt: NOW + HOUR });
  await device.settle();
  const mine = x.jobs.find((j) => j.account === "x-ada");
  if (mine) delete mine.account;

  await model.scheduleDraft({ draftId: twoId, runAt: NOW + 2 * HOUR });
  await device.settle();
  expect(x.jobs.map((j) => `${j.account ?? "-"}@${j.runAt - NOW}`).sort()).toEqual([`x-ada@${2 * HOUR}`, `x-zu@${2 * HOUR}`]);

  const again = x.jobs.find((j) => j.account === "x-ada");
  if (again) delete again.account;
  await model.unscheduleDraft(twoId);
  await device.settle();
  expect(x.jobs).toEqual([]);
});

test("a copy of a draft starts clean: nothing it was sent or submitted carries over", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  let stopAfter: number | undefined = 1;
  x.publish = (posts) => {
    const n = stopAfter ?? posts.length;
    const items = posts.slice(0, n).map((_, i) => ({ id: `x-${x.calls.length}-${i}`, url: `https://x.example/${i}` }));
    return n < posts.length ? { items, error: "x rate limit reached (429)" } : { items };
  };
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const origId = await model.createDraft(["一", "二", "三"], undefined, [{ platform: "x", owner: "me", account: "x-ada" }]);
  await model.publishDraft({ draftId: origId });
  expect(draftOf(model, origId)?.outcomes?.[0]?.sent).toBe(1);

  device.tick(1_000);
  const copy = await model.duplicateDraft(origId);
  expect(draftOf(model, copy)?.outcomes).toBeUndefined();
  expect(draftOf(model, copy)?.submitted).toBeUndefined();
  stopAfter = undefined;
  await model.publishDraft({ draftId: copy });
  const last = x.calls.filter((c) => c.call === "publish").at(-1);
  expect(((last?.input.posts ?? []) as ValueMap[]).map((p) => p.text)).toEqual(["一", "二", "三"]);
});

test("a scheduled post retains local sources through delivery, a second device and a correction without republishing", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const services = { x: x.service };
  const device = start(postApp, { me: ADA, now: NOW, services });
  const other = start(postApp, { me: ADA, now: NOW + 3 * HOUR, services });
  try {
    const post = device.model<PostModel>("post");
    const driver = drivePost(post);
    await device.settle();
    await driver.refreshConnections();
    const creator = [{ did: "did:web:performer.example" }];
    const event = `${ADA}~talk`;
    const from = [`${ADA}~transcript`];
    const creditText = "Published by the event team.";
    const { id } = await unwrapOutcome(post.commands.create.run({ text: "Highlights", event, from, creator, creditText }));
    await driver.scheduleDraft({ draftId: id, runAt: NOW + HOUR });
    await device.settle();
    device.tick(2 * HOUR);
    run(x.jobs[0]);
    await driver.refreshConnections();
    await device.settle();
    const key = receiptKey(id);
    const note = device.records("post/note")[0];
    expect(note?.header.key).toBe(key);
    expect(note?.body).toMatchObject({ event, from, creator, creditText });
    expect(note?.body?.receipts).toHaveLength(1);
    await other.settle();
    await drivePost(other.model<PostModel>("post")).refreshConnections();
    await other.settle();
    const replay = other.records("post/note")[0];
    if (!replay || !note) throw new Error("Missing scheduled receipt");
    expect(replay.body).not.toHaveProperty("creator");
    expect(checkUnit(postNotesUnit(CITY), [note, replay])).toMatchObject([{ key, creator, creditText, event, from }]);
    await unwrapOutcome(post.commands.setCredits.run({ id: key, creator: [{ name: "Reporter" }] }));
    await driver.refreshConnections();
    await device.settle();
    const corrected = device.records("post/note")[0];
    expect(corrected?.body).toMatchObject({ event, from, creator: [{ name: "Reporter" }] });
    expect(corrected?.body).not.toHaveProperty("creditText");
    expect(corrected?.body?.receipts).toEqual(note.body?.receipts);
    expect(x.calls.filter((c) => c.call === "schedule")).toHaveLength(1);
    expect(x.calls.filter((c) => c.call === "publish")).toHaveLength(0);
  } finally {
    device.dispose();
    other.dispose();
  }
});

test("read-back before the host's records arrive is safe: the same receipt twice is one note, a removal from elsewhere wins in any order", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const services = { x: x.service };
  const a = start(postApp, { me: ADA, now: NOW, services });
  const modelA = drivePost(a.model<PostModel>("post"));
  await a.settle();
  await modelA.refreshConnections();
  const id = await modelA.createDraft("两台设备都读回的帖子");
  await modelA.scheduleDraft({ draftId: id, runAt: NOW + HOUR });
  await a.settle();
  a.tick(2 * HOUR);
  run(x.jobs[0]);
  await modelA.refreshConnections();
  await a.settle();
  const key = receiptKey(id);
  const written = (await a.ctx.store.query({ type: "post/note", key }))[0];
  if (!written?.body) throw new Error("no receipt");

  const b = start(postApp, { me: ADA, now: NOW + 3 * HOUR, services });
  await b.settle();
  await drivePost(b.model<PostModel>("post")).refreshConnections();
  await b.settle();
  const again = (await b.ctx.store.query({ type: "post/note", key }))[0];
  expect(again?.header.at).toBe(written.header.at);
  expect(again?.body).toEqual(written.body);

  b.seed(ADA, { type: "post/note", key, to: CITY, at: Number(written.header.at), body: written.body });
  await b.settle();
  expect(
    b
      .model<PostModel>("post")
      .sources.studio.getSnapshot()
      .posted.map((n) => n.key),
  ).toEqual([key]);

  a.tick(HOUR);
  await modelA.takeDownNote(key);
  await a.settle();
  const fromA = await a.ctx.store.query({ type: "post/note", key, all: true });
  const tombstone = fromA.find((r) => r.body === undefined);
  expect(Number(tombstone?.header.at)).toBeGreaterThan(Number(written.header.at));
  const fromB = await b.ctx.store.query({ type: "post/note", key, all: true });
  const records = [...fromA, ...fromB];
  expect(checkUnit(postNotesUnit(CITY), records)).toEqual([]);
  expect(checkUnit(postNoteKeysUnit(CITY), records)).toEqual({ [noteKeyOf(ADA, key)]: "removed" });
});

test("a draft taken off the queue while the host cannot be told is taken off the host once it is back", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const laterId = await model.createDraft(["晚些再发"], undefined, [{ platform: "x", owner: "me", account: "x-ada" }]);
  await model.scheduleDraft({ draftId: laterId, runAt: NOW + HOUR });
  expect(x.jobs.map((j) => [j.id, j.status])).toEqual([[laterId, "queued"]]);

  x.down = true;
  await model.unscheduleDraft(laterId);
  expect(draftOf(model, laterId)?.scheduledAt).toBeUndefined();
  expect(draftOf(model, laterId)?.withdrawn).toBe(true);
  expect(x.jobs.map((j) => j.status)).toEqual(["queued"]);

  x.down = false;
  device.serve("x", x.service);
  await vi.waitFor(() => expect(draftOf(model, laterId)?.withdrawn).toBeUndefined());
  expect(x.jobs).toEqual([]);
  expect(draftOf(model, laterId)?.scheduledAt).toBeUndefined();
});

test("a withdrawn draft whose job the host sent first leaves nothing to take off, and the post is on record", async () => {
  const x = fakeHost("x", [{ id: "x-ada", handle: "ada_x", owner: "me" }]);
  const device = start(postApp, { me: ADA, now: NOW, services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const soonId = await model.createDraft(["马上就发"], undefined, [{ platform: "x", owner: "me", account: "x-ada" }]);
  await model.scheduleDraft({ draftId: soonId, runAt: NOW + HOUR });

  x.down = true;
  await model.unscheduleDraft(soonId);
  expect(draftOf(model, soonId)?.withdrawn).toBe(true);
  run(x.jobs[0]);

  x.down = false;
  device.serve("x", x.service);
  await vi.waitFor(() => expect(draftOf(model, soonId)?.withdrawn).toBeUndefined());
  const after = x.calls.slice(x.calls.findLastIndex((c) => c.call === "queue"));
  expect(after.some((c) => c.call === "unschedule")).toBe(false);
  await device.settle();
  expect(model.sources.studio.getSnapshot().posted[0]?.receipts.map((r) => r.platform)).toEqual(["x"]);
});

test("withdrawStep takes off only what still waits on the host", () => {
  expect(withdrawStep([])).toBe("done");
  expect(withdrawStep([{ status: "queued" }])).toBe("again");
  expect(withdrawStep([{ status: "sent" }])).toBe("done");
  expect(withdrawStep([{ status: "partial" }])).toBe("done");
  expect(withdrawStep([{ status: "failed" }])).toBe("done");
  expect(withdrawStep([{ status: "sent" }, { status: "queued" }])).toBe("again");
  expect(withdrawStep([{ status: "running" }])).toBe("again");
});

test("an account that is gone or broken is not dropped from a send: it is listed as not sent, kept on the draft, and sent once back", async () => {
  const x = fakeHost("x", [
    { id: "x-ada", handle: "ada_x", owner: "me" },
    { id: "x-zu", handle: "zuchiangmai", owner: "city" },
  ]);
  const device = start(postApp, { me: ADA, now: NOW, roles: ["coordinator"], services: { x: x.service } });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  await model.refreshConnections();
  const threeId = await model.createDraft(["一条"], undefined, [
    { platform: "x", owner: "me", account: "x-ada" },
    { platform: "x", owner: "city", account: "x-zu" },
    { platform: "x", owner: "me", account: "x-old" },
  ]);

  const res = await model.publishDraft({ draftId: threeId });
  expect(res.sentCount).toBe(2);
  expect(res.results.map((r) => [r.ok, r.ok ? "" : r.error])).toEqual([
    [true, ""],
    [true, ""],
    [false, "account"],
  ]);
  expect(res.errors).toHaveLength(1);
  expect(draftOf(model, threeId)?.targets).toEqual([{ platform: "x", owner: "me", account: "x-old" }]);
  expect(x.calls.filter((c) => c.call === "publish").map((c) => c.input.account)).toEqual(["x-ada", "x-zu"]);

  const again = await model.publishDraft({ draftId: threeId });
  expect(again).toMatchObject({ sentCount: 0, results: [{ ok: false, error: "account" }] });
  expect(draftOf(model, threeId)?.targets).toEqual([{ platform: "x", owner: "me", account: "x-old" }]);

  x.accounts.push({ id: "x-old", handle: "ada_old", owner: "me" });
  await model.refreshConnections();
  device.tick(1_000);
  const back = await model.publishDraft({ draftId: threeId });
  expect(back).toMatchObject({ sentCount: 1, errors: [] });
  expect(draftOf(model, threeId)).toBeUndefined();
});
