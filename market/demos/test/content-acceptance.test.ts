import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guarded } from "@pol/boot/sandbox";
import { type DemosMessageBlock, type DemosThreadState, description as demosDescription } from "@pol/contract/svc/demos";
import {
  CityService,
  ClockService,
  DataService,
  FileService,
  HostLink,
  identityOf,
  KeyService,
  LinkService,
  ProjectionService,
  RandomService,
  RecordClient,
  ServiceTable,
  SyncService,
} from "@pol/device";
import { NodeStorageService } from "@pol/device/node-storage";
import { createHandler, deliver, madeBlobs, Services, Storage, SvcFailure, staticKeys } from "@pol/host";
import { provider as createSvcProvider } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  NonceStore,
  RAW,
  randomSecretKey,
  recordCid,
  secretKeySigner,
  signRecord,
  utf8,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../src/index.ts";
import { previewDeliverable } from "../src/model.ts";
import { createPeerCommandBus } from "./peer-bus.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const me = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const origin = "http://127.0.0.1:9";
const topics = ["Seed exchange", "Open workshops", "Shared gardens"];
const notice = { title: "读书会", text: "周六下午三点小厅读书会" };
const noticeRequest = { bot: "demos", ask: "把「周六下午三点小厅读书会」存成一份通知草稿，先别发给任何人。", web: false };
const noticeReply = "通知草稿已备好，未发布。";
const request = "Prepare three illustrated articles with sources for my review. Do not publish.";
const revision = "Use an interview format for the second piece only. Keep the first and third as essays.";

interface TestJob {
  id: string;
  requestId?: string;
  bot: string;
  ask: string;
  steered?: string;
  state: DemosThreadState;
  question?: { callId: string; prompt: string; options: string[] };
  text?: string;
  deliverables: Array<{
    id: string;
    kind: "post_article" | "bulletin_notice";
    title: string;
    summary: string;
    body: string;
    createdAt: number;
    blobs?: Array<{ path: string; cid: string; mime: string; size: number }>;
  }>;
  messages: Array<{
    seq: number;
    eventSeq: number;
    messageId: string;
    threadId: string;
    role: "user" | "bot" | "system";
    requestId?: string;
    createdAt: number;
    blocksJson: string;
  }>;
}

async function contentCity(script: "articles" | "notice" = "articles") {
  const dir = mkdtempSync(join(tmpdir(), "pol-content-"));
  const storage = new Storage(dir);
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const citySigner = secretKeySigner(randomSecretKey());
  const keys = staticKeys({ [me]: [signer.pub], [city]: [citySigner.pub] });
  const services = new Services();
  const host = { storage, keys, services, nonces: new NonceStore() };
  const handle = createHandler(host);
  const blobs = madeBlobs(storage, "illustrations");
  const sources = topics.map((title, i) => {
    const key = `session-${i}`;
    const bytes = utf8(
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#ecf6e4"/><text x="16" y="40">${title}</text></svg>`,
    );
    const cid = blobs.put(bytes, storage.now()).toString();
    return {
      key,
      title,
      bytes,
      cid,
      ref: `${me}/arc/item/${key}`,
      text: `Participants shared a practical example of ${title.toLowerCase()}.`,
    };
  });

  const jobs = new Map<string, TestJob>();
  const receipts = new Map<string, string>();
  const prompts: string[] = [];
  let charges = 0;
  let seq = 0;

  const makeNoticeDeliverable = (jobId: string) => ({
    id: `deliv_${jobId}_notice`,
    kind: "bulletin_notice" as const,
    title: notice.title,
    summary: notice.text,
    body: JSON.stringify(notice),
    createdAt: 100,
  });

  const makeArticleDeliverables = () =>
    sources.map(({ key, title, ref, cid, bytes, text }, index) => ({
      id: `deliv_${key}`,
      kind: "post_article" as const,
      title,
      summary: text,
      body: JSON.stringify({
        title,
        blocks: [
          { kind: "paragraph", text: index === 1 ? `Q: What did the workshop cover?\nA: ${text}` : text },
          { kind: "image", cid, size: bytes.length, mime: "image/svg+xml", caption: title },
          { kind: "paragraph", text: `Source: ${ref}` },
        ],
      }),
      createdAt: 100 + index,
      blobs: [{ path: `${key}.svg`, cid, mime: "image/svg+xml", size: bytes.length }],
    }));

  const makeMsg = (
    threadId: string,
    msgSeq: number,
    role: "user" | "bot" | "system",
    blocks: readonly DemosMessageBlock[],
    at: number,
    requestId?: string,
  ) => ({
    seq: msgSeq,
    eventSeq: msgSeq,
    messageId: `m_${threadId}_${msgSeq}`,
    threadId,
    role,
    ...(requestId ? { requestId } : {}),
    createdAt: at,
    blocksJson: JSON.stringify(blocks),
  });

  const stubHandlers = new Proxy({} as Parameters<typeof createSvcProvider<typeof demosDescription>>[1], {
    get(_target, prop) {
      if (prop === "settings-get") return async () => ({ key: "ok" as const, provider: "Fixture", rosterRevision: "", rosterState: "" });
      if (prop === "threads-create") {
        return async (args: { bot?: string; title?: string }) => {
          seq += 1;
          const id = `ag_content_${seq}`;
          return {
            thread: {
              threadId: id,
              botId: args.bot ?? "demos",
              ownerDid: me,
              title: args.title ?? "",
              state: "idle" as const,
              tokens: 0,
              artifactCount: 0,
              createdAt: 100,
              updatedAt: 100,
            },
          };
        };
      }
      if (prop === "threads-send") {
        return async (args: { threadId?: string; text: string; bot?: string; requestId?: string }) => {
          if (args.threadId) {
            const existing = jobs.get(args.threadId);
            if (existing) {
              existing.steered = args.text;
              prompts.push(args.text);
              const nextSeq = existing.messages.length + 1;
              existing.messages.push(
                makeMsg(existing.id, nextSeq, "user", [{ kind: "text", text: args.text }], 100 + nextSeq, args.requestId),
              );
              return { threadId: existing.id, state: existing.state, seq: nextSeq, eventSeq: nextSeq };
            }
          }
          const reqId = args.requestId;
          if (reqId && receipts.has(reqId)) {
            const existing = jobs.get(receipts.get(reqId) ?? "");
            if (existing) return { threadId: existing.id, state: existing.state };
          }
          seq += 1;
          const id = args.threadId ?? `ag_content_${seq}`;
          prompts.push(args.text);
          charges += 420;
          const job: TestJob =
            script === "notice"
              ? {
                  id,
                  ...(reqId ? { requestId: reqId } : {}),
                  bot: args.bot ?? "demos",
                  ask: args.text,
                  state: "idle",
                  text: noticeReply,
                  deliverables: [makeNoticeDeliverable(id)],
                  messages: [
                    makeMsg(id, 1, "user", [{ kind: "text", text: args.text }], 100, reqId),
                    makeMsg(
                      id,
                      2,
                      "bot",
                      [
                        { kind: "tool", callId: "c1", tool: "attach_artifact", summary: notice.title, status: "done" },
                        {
                          kind: "artifact",
                          artifactId: `deliv_${id}_notice`,
                          name: notice.title,
                          version: 1,
                          mime: "application/json",
                          artifactKind: "bulletin_notice",
                          description: notice.text,
                          sizeBytes: 64,
                        },
                        { kind: "text", text: noticeReply },
                      ],
                      102,
                    ),
                  ],
                }
              : {
                  id,
                  ...(reqId ? { requestId: reqId } : {}),
                  bot: args.bot ?? "demos",
                  ask: args.text,
                  state: "waiting_input",
                  question: { callId: "scope", prompt: "Use the three public session notes?", options: ["Yes", "No"] },
                  deliverables: [],
                  messages: [
                    makeMsg(id, 1, "user", [{ kind: "text", text: args.text }], 100, reqId),
                    makeMsg(
                      id,
                      2,
                      "bot",
                      [
                        {
                          kind: "question",
                          questionId: "scope",
                          prompt: "Use the three public session notes?",
                          options: ["Yes", "No"],
                          status: "pending",
                        },
                      ],
                      101,
                    ),
                  ],
                };
          jobs.set(id, job);
          if (reqId) receipts.set(reqId, id);
          return { threadId: id, state: job.state, seq: job.messages.length, eventSeq: job.messages.length };
        };
      }
      if (prop === "threads-answer") {
        return async (args: { threadId: string; questionId: string; answer: string }) => {
          const j = jobs.get(args.threadId);
          if (!j) throw new SvcFailure("none", "no such thread");
          delete j.question;
          j.state = "idle";
          j.text = "Three illustrated drafts are ready for review.";
          j.deliverables = makeArticleDeliverables();
          const qIdx = j.messages.findIndex((m) => m.blocksJson.includes(`"questionId":"${args.questionId}"`));
          if (qIdx >= 0) {
            const orig = j.messages[qIdx]!;
            j.messages[qIdx] = {
              ...orig,
              eventSeq: j.messages.length + 1,
              blocksJson: JSON.stringify([
                {
                  kind: "question",
                  questionId: args.questionId,
                  prompt: "Use the three public session notes?",
                  options: ["Yes", "No"],
                  status: "answered",
                  answer: args.answer,
                },
              ]),
            };
          }
          const nextSeq = j.messages.length + 1;
          j.messages.push(
            makeMsg(
              j.id,
              nextSeq,
              "bot",
              [
                ...j.deliverables.map(
                  (d) =>
                    ({
                      kind: "artifact",
                      artifactId: d.id,
                      name: d.title,
                      version: 1,
                      mime: "application/json",
                      artifactKind: d.kind,
                      description: d.summary,
                      sizeBytes: 120,
                    }) as const,
                ),
                { kind: "text", text: j.text },
              ],
              104,
            ),
          );
          return { threadId: j.id, state: "running" as const };
        };
      }
      if (prop === "threads-get") {
        return async (args: { threadId: string }) => {
          const j = jobs.get(args.threadId);
          if (!j) throw new SvcFailure("none", "no such thread");
          return {
            thread: {
              threadId: j.id,
              botId: j.bot,
              ownerDid: me,
              title: j.ask,
              state: j.state,
              tokens: 120,
              artifactCount: j.deliverables.length,
              createdAt: 100,
              updatedAt: 105,
            },
            messages: j.messages,
            cursor: j.messages.reduce((max, m) => Math.max(max, m.eventSeq), 0),
            hasMoreBefore: false,
            queued: [],
            deliverables: j.deliverables,
          };
        };
      }
      if (prop === "threads-subscribe") {
        return async (args: { threadId: string }) => {
          const j = jobs.get(args.threadId);
          if (!j) throw new SvcFailure("none", "no such thread");
          return {
            threadId: j.id,
            state: j.state,
            cursor: j.messages.reduce((max, m) => Math.max(max, m.eventSeq), 0),
            messages: j.messages,
            events: [],
          };
        };
      }
      if (prop === "threads-list") {
        return async () => ({
          threads: [...jobs.values()].map((j) => ({
            threadId: j.id,
            botId: j.bot,
            ownerDid: me,
            title: j.ask,
            state: j.state,
            tokens: 120,
            artifactCount: j.deliverables.length,
            createdAt: 100,
            updatedAt: 105,
          })),
        });
      }
      if (prop === "bots-list") return async () => ({ bots: [] });
      if (prop === "bots-get")
        return async (args: { bot: string }) => ({
          bot: {
            botId: args.bot,
            ownerDid: me,
            agentDid: `did:zu:bot${args.bot}`,
            memoryCount: 0,
            routineCount: 0,
            skillCount: 0,
            unread: 0,
            updatedAt: 100,
          },
          soul: "",
          memoriesJson: "[]",
          skillsJson: "[]",
        });
      if (prop === "routines-list") return async () => ({ routines: [] });
      if (prop === "memory-list") return async () => ({ memories: [] });
      if (prop === "skills-list") return async () => ({ skills: [] });
      if (prop === "devices-pending") return async () => ({ items: [] });
      if (prop === "devices-grants") return async () => ({ grants: [] });
      return async () => ({});
    },
    has: () => true,
    ownKeys: () => Reflect.ownKeys(demosDescription.calls),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });

  const provider = createSvcProvider(demosDescription, stubHandlers, (did) => did === me);
  services.load(city, provider);

  const devices: Context[] = [];
  onTestFinished(async () => {
    for (const root of devices) await root.fiber.dispose();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const at = Math.trunc(storage.now()) - 20000;
  async function seed(type: string, key: string, body: ValueMap, by: string, offset: number, prev: Cid[] = []) {
    const header = await signRecord(
      { type, key, by, to: city, body: bodyCid(body), at: at + offset, prev },
      by === city ? citySigner : signer,
    );
    const cid = recordCid(header);
    expect((await deliver(host, { recs: [header], blocks: { [bodyCid(body).toString()]: body } }))[cid.toString()]).toBe("ok");
    return { header, body, cid };
  }
  const joined = await seed("city/role", "join", { who: me, kind: "resident", ok: true }, me, 1);
  const admitted = await seed("city/role", "admit", { who: me, kind: "resident", ok: true }, city, 2, [joined.cid]);
  const appointed = await seed("city/role", "appoint", { who: me, kind: "coordinator", ok: true }, city, 3, [admitted.cid]);
  for (const [index, source] of sources.entries()) {
    await seed("arc/item", source.key, { kind: "note", title: source.title, text: source.text }, me, 4 + index);
  }

  async function device(online: boolean, options?: { loseStart: boolean }) {
    const ctx = new Context();
    devices.push(ctx);
    ctx.on("link/fetch", async (req) => {
      if (!online) throw new TypeError("offline");
      const response = await handle(req);
      if (options?.loseStart && response.ok && new URL(req.url).pathname.endsWith("/zu-svc/demos/threads-send")) {
        throw new TypeError("Lost start response");
      }
      return response;
    });
    ctx.on("store/is-key", async (by, pub) => keys.isCurrentKey(by, pub));
    await ctx.use(NodeStorageService, { dir: join(dir, "device") });
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load(identityOf(me, secret));
    await ctx.use(LinkService, { origin });
    await ctx.use(ClockService);
    await ctx.use(RandomService);
    await ctx.use(CityService, { city, label: "Zuzalu" });
    await ctx.use(RecordClient, { directory: origin, dev: true, name: `records:${me}` });
    await ctx.use(DataService, { space: "personal", name: `data:${me}` });
    await ctx.use(FileService, { name: `files:${me}` });
    await ctx.use(ProjectionService, { settleMs: 0 });
    if (devices.length === 1) await ctx.store.acceptAll([joined, admitted, appointed]);
    await ctx.city.refresh();
    await ctx.city.settled();
    expect(ctx.city.now().holders.coordinator).toContain(me);
    if (online) {
      await ctx.use(SyncService, { city, live: false });
      await ctx.use(ServiceTable);
      await ctx.use(HostLink, { origin, city, retryMs: [] });
      await ctx.host.refresh();
      expect(ctx.host.names).toContain("demos");
    }
    const peerCtx = ctx
      .intercept("keys", { types: ["post/note", "arc/item", "arc/article", "arc/file"] })
      .intercept("data", { read: ["post/draft"], write: ["post/draft"] });
    ctx.provide("commandBus");
    ctx.set(
      "commandBus",
      createPeerCommandBus(() => peerCtx),
    );
    await ctx.intercept("keys", demos.grants.keys).intercept("data", demos.grants.data).use(guarded(demos, demos.name));
    const model = ctx["model.demos"];
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().ready).toBe(true));
    async function close() {
      await ctx.nodeStorage.flush();
      await ctx.fiber.dispose();
    }
    const drafts = () => ctx.intercept("data", { read: ["post/draft"] }).data.read("post/draft");
    return { ctx, model, commands: model.commands, close, drafts };
  }
  return { device, sources, provider, jobs, receipts, prompts, signer, storage, getCharges: () => charges };
}

test("a signed device can review three sourced articles offline over svc.demos, then sign each approved target only once", async () => {
  const { device, sources, prompts, signer, storage } = await contentCity();
  const first = await device(true);
  const start = await first.commands.dispatch.run({ bot: "demos", ask: request, web: false });
  if (!start.ok) throw new Error(JSON.stringify(start.error));
  const { job } = start.data;
  await first.commands.open.run({ job });
  expect(first.model.sources.state.getSnapshot().active).toMatchObject({
    state: "waiting_approval",
    question: { callId: "scope", options: ["Yes", "No"] },
  });
  const steer = await first.commands.steer.run({ job, text: revision });
  expect(steer).toMatchObject({ ok: true });
  const answer = await first.commands.answer.run({ job, callId: "scope", choice: "Yes", allow: true });
  expect(answer).toMatchObject({ ok: true });
  await first.commands.open.run({ job });
  const task = first.model.sources.state.getSnapshot().active;
  expect(prompts.join("\n")).toContain(revision);
  expect(task).toMatchObject({ state: "done" });
  expect(task?.deliverables).toHaveLength(3);
  const completion = task?.entries?.findLast((entry) => entry.kind === "assistant");
  expect(JSON.parse(completion?.data ?? "null")).toMatchObject({ verified: true });
  expect(await first.ctx.store.localQuery({ type: "post/note" })).toHaveLength(0);
  for (const item of task?.deliverables ?? []) {
    expect(item.blobs).toHaveLength(1);
    const cid = item.blobs[0]?.cid ?? "";
    expect(await first.ctx.files.read(cid)).toEqual(sources.find((source) => source.title === item.title)?.bytes);
  }
  const reopened = first.model.sources.state.getSnapshot().active;
  expect(reopened?.deliverables).toEqual(task?.deliverables);
  for (const item of reopened?.deliverables ?? []) {
    const source = sources.find((entry) => entry.title === item.title);
    if (!source) throw new Error("Unexpected article");
    const preview = previewDeliverable(item);
    if (preview.kind !== "post_article") throw new Error("Expected an article");
    const text = preview.blocks.map((block) => block.text ?? "").join("\n");
    expect(text).toContain(source.text);
    expect(text).toContain(source.ref);
    expect(text.includes("Q:")).toBe(source === sources[1]);
    const image = preview.blocks.find((block) => block.kind === "image")?.blob;
    expect(image?.cid).toBe(source.cid);
    const bytes = await first.ctx.files.read(source.cid);
    expect(bytes).toEqual(source.bytes);
    expect(bytes && Cid.of(RAW, bytes).toString()).toBe(source.cid);
  }
  await first.close();

  const offline = await device(false);
  expect(offline.model.sources.state.getSnapshot().ready).toBe(true);
  for (const source of sources) {
    const bytes = await offline.ctx.files.read(source.cid);
    expect(bytes).toEqual(source.bytes);
  }
  await offline.close();

  const connected = await device(true);
  await connected.commands.open.run({ job });
  const accepted = new Map<string, { key: string; receipt: string }>();
  for (const item of reopened?.deliverables ?? []) {
    const input = { job, deliverableId: item.id, target: "post_note" } as const;
    const adopted = await connected.commands.adopt.run(input);
    if (!adopted.ok || !adopted.data.keys[0] || !adopted.data.receiptKey) throw new Error("Adoption produced no receipt");
    expect(adopted.data.keys).toHaveLength(1);
    accepted.set(item.id, { key: adopted.data.keys[0], receipt: adopted.data.receiptKey });
    expect(await connected.commands.adopt.run(input)).toEqual(adopted);
  }
  await connected.ctx.sync.now({ to: city });
  await vi.waitFor(() => expect(connected.ctx.store.pending()).toHaveLength(0));
  await connected.close();

  const check = await device(true);
  await check.commands.open.run({ job });
  expect(accepted.size).toBe(3);
  for (const item of reopened?.deliverables ?? []) {
    const source = sources.find((entry) => entry.title === item.title);
    const target = accepted.get(item.id);
    if (!source || !target) throw new Error("Missing source or accepted target");
    expect(await check.commands.adopt.run({ job, deliverableId: item.id, target: "post_note" })).toMatchObject({
      ok: true,
      data: { keys: [target.key], receiptKey: target.receipt },
    });
    const [note] = await check.ctx.store.localQuery({ by: me, type: "post/note", key: target.key });
    expect(note?.body?.text).toContain(source.text);
    expect(note?.body?.text).toContain(source.ref);
    expect(note?.body?.media).toMatchObject([{ cid: source.cid, size: source.bytes.length, mime: "image/svg+xml" }]);
  }
  await check.ctx.sync.now({ to: city });
  const records = await check.ctx.store.localQuery({ by: me, type: "post/note", all: true });
  expect(records).toHaveLength(3);
  for (const { header, body, cid } of records) {
    expect(header.to).toBe(city);
    expect(await verifyRecord(header, { isKeyOf: (by, pub) => by === me && pub === signer.pub })).toMatchObject({ ok: true });
    expect(body && bodyCid(body).toString()).toBe(header.body?.toString());
    expect(
      storage
        .existing(me)
        ?.atPath("post/note", header.key)
        .map((held) => held.cid.toString()),
    ).toEqual([cid.toString()]);
  }
}, 20000);

async function checkNotice(model: Context["model.demos"], job: string) {
  await model.commands.open.run({ job });
  const task = model.sources.state.getSnapshot().active;
  expect(task).toMatchObject({ job, state: "done", ask: noticeRequest.ask, text: noticeReply });
  expect(task?.deliverables).toHaveLength(1);
  const draft = task?.deliverables[0];
  if (!draft) throw new Error("Missing notice draft");
  expect(previewDeliverable(draft)).toMatchObject({ kind: "bulletin_notice", ...notice });
  return draft;
}

async function checkUnpublished(ctx: Context, storage: Storage) {
  for (const type of ["notice/post", "post/note", "demos/receipt"]) {
    expect(await ctx.store.localQuery({ type, all: true })).toHaveLength(0);
    for (const actor of [city, me])
      expect(
        storage
          .existing(actor)
          ?.paths()
          .filter((record) => record.type === type),
      ).toEqual([]);
  }
  expect(ctx.store.pending()).toHaveLength(0);
}

test("a notice stays in the assistant until Save Draft creates one local Post draft", async () => {
  const { device, storage } = await contentCity("notice");
  const first = await device(true);
  expect(await first.drafts()).toHaveLength(0);
  const start = await first.commands.dispatch.run(noticeRequest);
  if (!start.ok) throw new Error(JSON.stringify(start.error));
  const { job } = start.data;
  const draft = await checkNotice(first.model, job);
  expect(await first.drafts()).toHaveLength(0);
  await checkUnpublished(first.ctx, storage);
  const save = { job, deliverableId: draft.id, target: "post_draft" } as const;
  const saved = await first.commands.adopt.run(save);
  if (!saved.ok) throw new Error(JSON.stringify(saved.error));
  const drafts = await first.drafts();
  expect(drafts).toMatchObject([
    {
      key: saved.data.keys[0],
      value: { title: notice.title, blocks: [{ kind: "paragraph", text: expect.stringContaining(notice.text) }], targets: [], to: [] },
    },
  ]);
  await first.close();

  const offline = await device(false);
  expect(await offline.drafts()).toEqual(drafts);
  expect(offline.model.sources.state.getSnapshot().receipts).toHaveLength(1);
  await checkUnpublished(offline.ctx, storage);
  await offline.close();

  const reopened = await device(true);
  expect(await checkNotice(reopened.model, job)).toEqual(draft);
  expect(await reopened.drafts()).toEqual(drafts);
  expect(await reopened.commands.adopt.run(save)).toEqual(saved);
  expect(await reopened.drafts()).toEqual(drafts);
  await checkUnpublished(reopened.ctx, storage);
}, 20000);

test("retrying a lost notice response after reload reuses one draft without another tool call or charge", async () => {
  const { device, provider, jobs, receipts, storage, getCharges, prompts } = await contentCity("notice");
  const req = { ...noticeRequest, idempotencyKey: "R13" };
  const first = await device(true, { loseStart: true });
  expect((await first.commands.dispatch.run(req)).ok).toBe(false);
  const jobId = receipts.get(req.idempotencyKey);
  const job = jobId ? jobs.get(jobId) : undefined;
  if (!job) throw new Error("Missing accepted request");
  expect(job.state).toBe("idle");
  expect(job.deliverables).toHaveLength(1);
  const threadView = (await provider.call("threads-get", { threadId: job.id }, { asker: me, to: city })) as {
    messages: Array<{ role: string; blocksJson: string }>;
  };
  expect(threadView.messages.filter((m) => m.role === "user")).toHaveLength(1);
  const tools = threadView.messages.flatMap((m) =>
    (JSON.parse(m.blocksJson) as Array<{ kind: string; tool?: string }>).filter((b) => b.kind === "tool").map((b) => b.tool),
  );
  expect(tools).toEqual(["attach_artifact"]);
  const charge = getCharges();
  expect(charge).toBeGreaterThan(0);
  expect(prompts).toEqual([noticeRequest.ask]);
  await checkUnpublished(first.ctx, storage);
  await first.close();

  const second = await device(true);
  const retried = await second.commands.dispatch.run(req);
  expect(retried).toMatchObject({ ok: true, data: { job: job.id, state: "done" } });
  expect((await checkNotice(second.model, job.id)).id).toBe(job.deliverables[0]?.id);
  expect(jobs.size).toBe(1);
  expect(prompts).toEqual([noticeRequest.ask]);
  expect(getCharges()).toBe(charge);
  await checkUnpublished(second.ctx, storage);
}, 20000);
