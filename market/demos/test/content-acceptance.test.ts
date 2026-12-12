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

const city = "did:zu:cccccccccccccccccccccccc";
const me = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const origin = "http://127.0.0.1:9";
const topics = ["Seed exchange", "Open workshops", "Shared gardens"];
const request = "Prepare three illustrated articles with sources for my review. Do not publish.";
const revision = "Use an interview format for the second piece only. Keep the first and third as essays.";

function tool(name: string, id: string, args: unknown) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

async function contentCity() {
  const dir = mkdtempSync(join(tmpdir(), "pol-content-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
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
  const { meter } = memoryQuota().register(agentMeter(config));
  const prompts: string[] = [];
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
        const base = { model: "scripted-content", tokens: 12, text: "", cut: false };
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
    store.close();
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

  async function device(online: boolean) {
    const ctx = new Context();
    devices.push(ctx);
    ctx.on("link/fetch", (req) => (online ? handle(req) : Promise.reject(new TypeError("offline"))));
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
    await ctx.intercept("keys", demos.grants.keys).intercept("data", demos.grants.data).use(guarded(demos, demos.name));
    const model = ctx["model.demos"];
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().ready).toBe(true));
    async function close() {
      await ctx.nodeStorage.flush();
      await ctx.fiber.dispose();
    }
    return { ctx, model, commands: model.commands, close };
  }
  return { device, sources, runner, prompts, signer, storage };
}

test("a signed device can review three sourced articles offline, then sign each approved target only once", async () => {
  const { device, sources, runner, prompts, signer, storage } = await contentCity();
  const first = await device(true);
  const start = await first.commands.dispatch.run({ bot: "content", ask: request, web: false });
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
  const completion = task?.events.find((event) => event.kind === "done");
  expect(JSON.parse(completion?.data ?? "null")).toMatchObject({ verified: true });
  expect(await first.ctx.store.localQuery({ type: "post/note" })).toHaveLength(0);
  for (const item of task?.deliverables ?? []) {
    expect(item.blobs).toHaveLength(1);
    const cid = item.blobs[0]?.cid ?? "";
    expect(await first.ctx.files.read(cid)).toEqual(sources.find((source) => source.title === item.title)?.bytes);
  }
  await first.close();

  const offline = await device(false);
  await offline.commands.open.run({ job });
  const reopened = offline.model.sources.state.getSnapshot().active;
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
    const bytes = await offline.ctx.files.read(source.cid);
    expect(bytes).toEqual(source.bytes);
    expect(bytes && Cid.of(RAW, bytes).toString()).toBe(source.cid);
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
    expect(receipt?.body).toMatchObject({ job, deliverableId: item.id, target: "post_note", targetKeys: [target.key] });
  }
  await check.ctx.sync.now({ to: city });
  for (const type of ["post/note", "demos/receipt"]) {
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
