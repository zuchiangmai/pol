import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guarded } from "@pol/boot/sandbox";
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
import { createHandler, deliver, madeBlobs, Services, Storage, staticKeys } from "@pol/host";
import { AgentStore, agentDbPath, agentMeter, agentProvider, Config, createBuiltinTools, ToolRegistry } from "@pol/svc-agent";
import { createPiVm } from "@pol/svc-agent/testing";
import { KeyState, memoryQuota } from "@pol/svc-kit";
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

function tool(name: string, id: string, args: unknown) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

async function contentCity(script: "articles" | "notice" | "apps" = "articles") {
  const dir = mkdtempSync(join(tmpdir(), "pol-content-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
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
  const vm = createPiVm(join(dir, "vm"));
  const sandbox = vm.sandbox();
  const config = Config({});
  const quota = memoryQuota();
  const { meter } = quota.register(agentMeter(config));
  const prompts: string[] = [];
  const tools: string[][] = [];
  const toolOutputs: string[] = [];
  let step = 0;
  const { provider, runner, gate } = agentProvider({
    config,
    city,
    store,
    storage,
    meter,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    keys: new KeyState("fixture"),
    is: (did) => did === me,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    completer: {
      provider: "Fixture",
      model: "scripted-content",
      async chat(input) {
        const prompt = [...input.messages].reverse().find((message) => message.role === "user")?.content ?? "";
        prompts.push(prompt);
        for (const message of input.messages) {
          if (message.role === "tool") toolOutputs.push(message.content);
        }
        const base = { model: "scripted-content", tokens: 12, text: "", cut: false };
        if (script === "apps") {
          tools.push((input.tools ?? []).map((tool) => tool.function.name));
          const hasArticle = input.messages.some(
            (message) => message.role === "user" && message.content.includes("Write from the recording"),
          );
          if (hasArticle && prompt.includes("Find session notes") && input.messages.at(-1)?.role !== "tool") {
            return { ...base, calls: [tool("search_records", "notes", { type: "arc/item", limit: 3 })] };
          }
          if (
            hasArticle &&
            tools.at(-1)?.includes("tool_search") &&
            !tools.at(-1)?.includes("pol_event_materials") &&
            input.messages.at(-1)?.tool_call_id !== "discover"
          ) {
            return { ...base, calls: [tool("tool_search", "discover", { query: "event_materials" })] };
          }
          return { ...base, text: "Done." };
        }
        if (script === "notice") {
          if (step++ === 0) {
            const draft = { kind: "bulletin_notice", title: notice.title, body: notice };
            return { ...base, calls: [tool("deliver_draft", "notice", draft)] };
          }
          return { ...base, text: noticeReply };
        }
        if (!step) {
          step++;
          return {
            ...base,
            calls: [tool("ask_owner", "scope", { prompt: "Use the three public session notes?", options: ["Yes", "No"] })],
          };
        }
        if (!prompt.includes(revision)) return { ...base, text: "I will use the public session notes." };
        if (step++ === 1) return { ...base, calls: [tool("search_records", "sources", { type: "arc/item", limit: 3 })] };
        if (step === 3)
          return {
            ...base,
            calls: sources.map(({ key, title, ref, cid, bytes, text }, index) =>
              tool("deliver_draft", key, {
                kind: "post_article",
                title,
                body: {
                  title,
                  blocks: [
                    { kind: "paragraph", text: index === 1 ? `Q: What did the workshop cover?\nA: ${text}` : text },
                    { kind: "image", cid, size: bytes.length, mime: "image/svg+xml", caption: title },
                    { kind: "paragraph", text: `Source: ${ref}` },
                  ],
                },
              }),
            ),
          };
        return { ...base, text: "Three illustrated drafts are ready for review." };
      },
    },
  });
  vm.attach(gate);
  services.load(city, provider);
  const devices: Context[] = [];
  onTestFinished(async () => {
    for (const root of devices) await root.fiber.dispose();
    runner.dispose();
    await store.close();
    quota.ledger.close();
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
      if (options?.loseStart && response.ok && new URL(req.url).pathname.endsWith("/zu-svc/agent/start")) {
        await runner.drain();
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
      expect(ctx.host.names).toContain("agent");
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
  return { device, sources, provider, runner, prompts, signer, storage, store, quota, tools, toolOutputs };
}

test("direct messages refresh tools in the same writing conversation without changing another chat", async () => {
  const { device, provider, runner, store, tools, toolOutputs } = await contentCity("apps");
  const bot = "demos";
  const home = runner.start(me, { bot, continueBot: true, ask: "Hello", plugins: ["events", "archive"], uses: ["records", "blobs"] });
  await runner.drain();
  const article = runner.start(me, {
    bot,
    role: "editor",
    profile: "writing",
    continueBot: false,
    ask: "Write from the recording",
    plugins: [],
    uses: ["blobs", "vision"],
  });
  await runner.drain();
  expect(tools.at(-1)).not.toContain("pol_search_records");
  expect(store.getJob(article.job)?.checkpoints.length).toBeGreaterThan(0);
  const signed = await device(true);
  await signed.commands.open.run({ job: article.job });
  const next = await signed.commands.steer.run({ job: article.job, text: "Find session notes in Archive" });
  if (!next.ok) throw new Error(JSON.stringify(next.error));
  await runner.drain();
  expect(next.data.job).toBe(article.job);
  expect(store.getJob(home.job)).toMatchObject({ plugins: ["events", "archive"], uses: ["records", "blobs"] });
  expect(store.getJob(next.data.job)).toMatchObject({
    state: "done",
    plugins: expect.arrayContaining(["archive", "events"]),
    uses: expect.arrayContaining(["records"]),
  });
  expect(store.getBotHead(city, me, bot)?.homeJobId).toBe(home.job);
  expect(tools.at(-1)).toEqual(expect.arrayContaining(["pol_search_records", "pol_event_materials"]));
  const view = await provider.call("view", { job: next.data.job }, { asker: me, to: city });
  const toolResult = view.entries.find((entry) => entry.kind === "tool_result" && entry.tool === "search_records");
  expect(toolResult).toMatchObject({ kind: "tool_result", tool: "search_records" });
  expect(toolResult?.isError).not.toBe(true);
  expect(toolResult?.data).toBeUndefined();
  expect(toolOutputs.join("\n")).toContain(topics[0]);
  for (const disabled of [true, false]) {
    await signed.commands.configure.run({ disabledPlugins: disabled ? ["archive"] : [] });
    const followUp = await signed.commands.steer.run({ job: article.job, text: "Check the available tools" });
    expect(followUp).toMatchObject({ ok: true, data: { job: article.job } });
    await runner.drain();
    expect(store.getJob(article.job)?.plugins?.includes("archive")).toBe(!disabled);
    expect(tools.at(-1)?.includes("pol_event_materials")).toBe(!disabled);
  }
}, 20000);

test("a signed device can review three sourced articles offline, then sign each approved target only once", async () => {
  const { device, sources, runner, prompts, signer, storage } = await contentCity();
  const first = await device(true);
  const start = await first.commands.dispatch.run({ bot: "demos", ask: request, web: false });
  if (!start.ok) throw new Error(JSON.stringify(start.error));
  const { job } = start.data;
  await runner.drain();
  await first.commands.open.run({ job });
  expect(first.model.sources.state.getSnapshot().active).toMatchObject({
    state: "waiting_approval",
    question: { callId: "scope", options: ["Yes", "No"] },
  });
  const steer = await first.commands.steer.run({ job, text: revision });
  expect(steer).toMatchObject({ ok: true });
  const answer = await first.commands.answer.run({ job, callId: "scope", choice: "Yes", allow: true });
  expect(answer).toMatchObject({ ok: true });
  await runner.drain();
  await first.commands.open.run({ job });
  const task = first.model.sources.state.getSnapshot().active;
  expect(prompts.join("\n")).toContain(revision);
  expect(task).toMatchObject({ state: "done" });
  expect(task?.deliverables).toHaveLength(3);
  const completion =
    task?.entries?.find((entry) => entry.kind === "status" && entry.mode === "done") ?? task?.events.find((event) => event.kind === "done");
  expect(JSON.parse(completion?.data ?? "null")).toMatchObject({ verified: true });
  expect(await first.ctx.store.localQuery({ type: "post/note" })).toHaveLength(0);
  for (const item of task?.deliverables ?? []) {
    expect(item.blobs).toHaveLength(1);
    const cid = item.blobs[0]?.cid ?? "";
    expect(await first.ctx.files.read(cid)).toEqual(sources.find((source) => source.title === item.title)?.bytes);
  }
  expect(await first.ctx.intercept("data", { read: ["demos/tasks"] }).data.read("demos/tasks")).toEqual([]);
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
    const [receipt] = await check.ctx.store.localQuery({ by: me, type: "demos/receipt", key: target.receipt });
    expect(receipt).toBeUndefined();
    expect(check.model.sources.state.getSnapshot().receipts.find((r) => r.key === target.receipt)).toMatchObject({
      job,
      deliverableId: item.id,
      scope: "self",
      by: me,
      target: "post_note",
      targetKeys: [target.key],
    });
  }
  await check.ctx.sync.now({ to: city });
  for (const type of ["post/note"]) {
    const records = await check.ctx.store.localQuery({ by: me, type, all: true });
    expect(records).toHaveLength(3);
    for (const { header, body, cid } of records) {
      expect(header.to).toBe(city);
      expect(await verifyRecord(header, { isKeyOf: (by, pub) => by === me && pub === signer.pub })).toMatchObject({ ok: true });
      expect(body && bodyCid(body).toString()).toBe(header.body?.toString());
      expect(
        storage
          .existing(me)
          ?.atPath(type, header.key)
          .map((held) => held.cid.toString()),
      ).toEqual([cid.toString()]);
    }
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
  const { device, runner, storage } = await contentCity("notice");
  const first = await device(true);
  expect(await first.drafts()).toHaveLength(0);
  const start = await first.commands.dispatch.run(noticeRequest);
  if (!start.ok) throw new Error(JSON.stringify(start.error));
  const { job } = start.data;
  await runner.drain();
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
  const { device, provider, runner, storage, store, quota, prompts } = await contentCity("notice");
  const request = { ...noticeRequest, idempotencyKey: "R13" };
  const first = await device(true, { loseStart: true });
  expect((await first.commands.dispatch.run(request)).ok).toBe(false);
  await runner.drain();
  const job = store.findJobByClientId(city, me, request.idempotencyKey);
  if (!job) throw new Error("Missing accepted request");
  expect(job.state).toBe("done");
  expect(job.deliverables).toHaveLength(1);
  const view = await provider.call("view", { job: job.id }, { asker: me, to: city });
  expect(view.entries.filter((entry) => entry.kind === "user")).toHaveLength(1);
  expect(view.entries.filter((entry) => entry.kind === "tool_call").map((entry) => entry.tool)).toEqual(["deliver_draft"]);
  const charge = quota.overview().monthMicros;
  expect(charge).toBeGreaterThan(0);
  expect(prompts[0]).toContain(noticeRequest.ask);
  expect(prompts).toHaveLength(2);
  await checkUnpublished(first.ctx, storage);
  await first.close();

  const second = await device(true);
  const retried = await second.commands.dispatch.run(request);
  expect(retried).toMatchObject({ ok: true, data: { job: job.id, state: "done" } });
  await runner.drain();
  expect((await checkNotice(second.model, job.id)).id).toBe(job.deliverables[0]?.id);
  expect(store.listJobsForOwner(city, me, 10)).toHaveLength(1);
  expect(store.getJob(job.id)?.deliverables).toEqual(job.deliverables);
  expect((await provider.call("view", { job: job.id }, { asker: me, to: city })).entries).toEqual(view.entries);
  expect(prompts).toHaveLength(2);
  expect(quota.overview().monthMicros).toBe(charge);
  await checkUnpublished(second.ctx, storage);
}, 20000);
