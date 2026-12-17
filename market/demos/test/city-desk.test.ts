import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { transcriptBytes } from "@pol/app-kit";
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
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, type Cid, NonceStore, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import { topCityItem } from "../src/city-desk.ts";
import * as demos from "../src/index.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const anna = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const ben = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const origin = "http://127.0.0.1:9";
const HOUR = 3_600_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const M4A = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0]);
const REVISION = "Make the title shorter, and keep the latency figure.";

function call(id: string, name: string, args: Record<string, unknown>) {
  return {
    text: "",
    model: "scripted-city",
    tokens: 12,
    cut: false,
    calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  };
}

async function cityDeskCity() {
  const dir = mkdtempSync(join(tmpdir(), "pol-city-desk-"));
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const secrets = new Map([anna, ben].map((who) => [who, randomSecretKey()] as const));
  const signers = new Map([...secrets].map(([who, secret]) => [who, secretKeySigner(secret)] as const));
  const pub = (who: string) => signers.get(who)?.pub ?? "";
  const citySigner = secretKeySigner(randomSecretKey());
  const keys = staticKeys({ [anna]: [pub(anna)], [ben]: [pub(ben)], [city]: [citySigner.pub] });
  const services = new Services();
  const host = { storage, keys, services, nonces: new NonceStore() };
  const handle = createHandler(host);
  const blobs = madeBlobs(storage, "materials");
  const prompts: string[] = [];
  const published: { input: unknown; approvedBy: string }[] = [];
  let step = 0;
  const config = Config({});
  const quota = memoryQuota();
  const { meter } = quota.register(agentMeter(config));
  const { provider, runner, proactive } = agentProvider({
    config,
    city,
    store,
    storage,
    meter,
    tools: new ToolRegistry(createBuiltinTools({ getSandbox: () => undefined, sandboxTimeoutMs: 10_000 })),
    agentTools: {
      async listAvailableTools() {
        return [
          { name: "propose_draft", description: "Save a draft for review.", effect: "draft", inputSchema: { type: "object" } },
          { name: "publish_city_archive", description: "Publish to the city archive.", effect: "write", inputSchema: { type: "object" } },
        ];
      },
      async invoke(_ctx, toolCall, opts) {
        if (toolCall.name === "propose_draft") {
          return { kind: "ok", uiPayload: { draft: "bft-recap" }, modelSummary: "Drafted the BFT recap." };
        }
        if (!opts?.approved) {
          return {
            kind: "needs_approval",
            callId: toolCall.callId,
            preview: { title: "Publish to the archive", summary: "Publish the BFT recap", input: JSON.stringify(toolCall.input) },
          };
        }
        published.push({ input: toolCall.input, approvedBy: opts.approved.approvedBy });
        return { kind: "ok", uiPayload: { published: "bft-recap" }, modelSummary: "Published the BFT recap." };
      },
    },
    keys: new KeyState("fixture"),
    is: (did, who) => did === anna || did === ben || (who === "resident" && did !== undefined),
    getSandbox: () => undefined,
    completer: {
      provider: "Fixture",
      model: "scripted-city",
      async chat(input) {
        prompts.push(input.messages.map((message) => String(message.content ?? "")).join("\n"));
        step++;
        if (step === 1) return call("d1", "propose_draft", { title: "Sub-second BFT finality, explained" });
        if (step === 2) return call("p1", "publish_city_archive", { title: "Sub-second BFT finality, explained", key: "bft-recap" });
        if (step === 3) return call("p2", "publish_city_archive", { title: "BFT finality in one page", key: "bft-recap" });
        return { model: "scripted-city", tokens: 8, cut: false, text: "Published the recap." };
      },
    },
  });
  services.load(city, provider);
  const devices: Context[] = [];
  onTestFinished(async () => {
    for (const root of devices) await root.fiber.dispose();
    runner.dispose();
    store.close();
    quota.ledger.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const now = Math.trunc(storage.now());
  const at = now - 20_000;
  let offset = 0;
  async function seed(type: string, key: string, body: ValueMap, by: string, prev: Cid[] = []) {
    const header = await signRecord(
      { type, key, by, to: city, body: bodyCid(body), at: at + ++offset, ...(prev.length ? { prev } : {}) },
      signers.get(by) ?? citySigner,
    );
    const cid = recordCid(header);
    expect((await deliver(host, { recs: [header], blocks: { [bodyCid(body).toString()]: body } }))[cid.toString()]).toBe("ok");
    return { header, body, cid };
  }
  const roles: Awaited<ReturnType<typeof seed>>[] = [];
  const chained = async (key: string, body: ValueMap, by: string) => {
    const last = roles.at(-1);
    const record = await seed("city/role", key, body, by, last ? [last.cid] : []);
    roles.push(record);
  };
  for (const who of [anna, ben]) {
    const tag = who === anna ? "anna" : "ben";
    await chained(`join-${tag}`, { who, kind: "resident", ok: true }, who);
    await chained(`admit-${tag}`, { who, kind: "resident", ok: true }, city);
    await chained(`appoint-${tag}`, { who, kind: "coordinator", ok: true }, city);
  }
  const file = (bytes: Uint8Array) => ({ cid: blobs.put(bytes, now).toString(), size: bytes.byteLength });
  const start = now - 3 * HOUR;
  const end = now - 2 * HOUR;
  const transcript = file(
    transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "0", text: "Pipelined quorum certificates cut commit latency." }] }),
  );
  const audio = file(M4A);
  await seed("ev/event", "bft", { title: "Sub-Second BFT Finality", start, end, place: "Hall", about: "A talk." }, anna);
  await seed(
    "tape/take",
    "bft",
    {
      event: `${anna}~bft`,
      title: "Recording",
      start,
      end,
      text: { file: transcript.cid, size: transcript.size },
      parts: [{ n: 0, t0: 0, dur: 60_000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
    },
    anna,
  );
  await seed("arc/deck", "bft", { title: "Slides", event: `${anna}~bft`, pages: 1, files: [{ ...file(PNG), type: "image/png" }] }, anna);

  async function device(me: string) {
    const ctx = new Context();
    devices.push(ctx);
    ctx.on("link/fetch", (req) => handle(req));
    ctx.on("store/is-key", async (by, pub) => keys.isCurrentKey(by, pub));
    await ctx.use(NodeStorageService, { dir: join(dir, `device-${me.slice(-4)}`) });
    await ctx.use(KeyService, { sensitive: [] });
    ctx.keys.load(identityOf(me, secrets.get(me) ?? randomSecretKey()));
    await ctx.use(LinkService, { origin });
    await ctx.use(ClockService);
    await ctx.use(RandomService);
    await ctx.use(CityService, { city, label: "Zuzalu" });
    await ctx.use(RecordClient, { directory: origin, dev: true, name: `records:${me}` });
    await ctx.use(DataService, { space: "personal", name: `data:${me}` });
    await ctx.use(FileService, { name: `files:${me}` });
    await ctx.use(ProjectionService, { settleMs: 0 });
    await ctx.store.acceptAll(roles);
    await ctx.city.refresh();
    await ctx.city.settled();
    expect(ctx.city.now().holders.coordinator).toContain(me);
    await ctx.use(SyncService, { city, live: false });
    await ctx.use(ServiceTable);
    await ctx.use(HostLink, { origin, city, retryMs: [] });
    await ctx.host.refresh();
    await ctx.intercept("keys", demos.grants.keys).intercept("data", demos.grants.data).use(guarded(demos, demos.name));
    const model = ctx["model.demos"];
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().ready).toBe(true));
    return { model, commands: model.commands, desk: () => model.sources.cityDesk.getSnapshot() };
  }
  return { device, proactive, prompts, published };
}

test("two coordinators share one recap card: A starts it, B revises and confirms the publish, and the item closes", async () => {
  const h = await cityDeskCity();
  await h.proactive.sweep();
  await h.proactive.sweep();
  expect(h.prompts).toHaveLength(0);

  const a = await h.device(anna);
  const b = await h.device(ben);
  const seenByA = await a.commands.cityItems.run({ sync: true });
  const seenByB = await b.commands.cityItems.run({ sync: true });
  if (!seenByA.ok || !seenByB.ok) throw new Error("city items unavailable");
  expect(seenByA.data.items).toHaveLength(1);
  expect(seenByA.data.top).toMatchObject({ kind: "event_recap", state: "new", title: "Write up “Sub-Second BFT Finality”" });
  expect(seenByB.data.top).toEqual(seenByA.data.top);
  expect(b.desk().top).toEqual(a.desk().top);
  const card = seenByA.data.top;
  if (!card) throw new Error("missing card");

  const started = await a.commands.cityItem.run({ id: card.id, action: "do", version: card.version });
  if (!started.ok) throw new Error(JSON.stringify(started.error));
  const job = started.data.job ?? "";
  expect(job).not.toBe("");

  const stale = await b.commands.cityItem.run({ id: card.id, action: "do", version: card.version });
  expect(stale).toMatchObject({ ok: true, data: { job } });
  expect(b.desk().items[0]).toMatchObject({ assignee: anna, job });
  expect(h.prompts.filter((prompt) => prompt.includes(`[City item ${card.id}`))).toHaveLength(h.prompts.length);

  await vi.waitFor(async () => {
    const view = await b.commands.cityJob.run({ job });
    expect(view).toMatchObject({ ok: true, data: { state: "waiting_approval", pending: { callId: "p1" } } });
  });
  await b.commands.cityItems.run({ sync: true });
  expect(b.desk().top).toMatchObject({ id: card.id, state: "review", assignee: anna, job });
  expect(b.desk().top?.outputs).toEqual([expect.objectContaining({ kind: "draft", tool: "propose_draft", by: anna, job })]);

  const opened = await b.commands.cityItem.run({ id: card.id, action: "do", version: b.desk().top?.version ?? 0 });
  expect(opened).toMatchObject({ ok: true, data: { job, state: "waiting_approval" } });
  expect(b.desk().view).toMatchObject({ job, pending: { callId: "p1", tool: "publish_city_archive" } });

  const revised = await b.commands.cityRevise.run({ job, text: REVISION });
  expect(revised.ok).toBe(true);
  await vi.waitFor(async () => {
    const view = await b.commands.cityJob.run({ job });
    expect(view).toMatchObject({ ok: true, data: { state: "waiting_approval", pending: { callId: "p2" } } });
  });
  expect(h.prompts.at(-1)).toContain(REVISION);
  expect(h.published).toHaveLength(0);

  const edited = JSON.stringify({ title: "BFT finality in one page", text: "Edited by Ben.", key: "bft-recap" });
  const confirmed = await b.commands.cityConfirm.run({ job, callId: "p2", allow: true, input: edited });
  expect(confirmed.ok).toBe(true);
  await vi.waitFor(async () => expect(await b.commands.cityJob.run({ job })).toMatchObject({ ok: true, data: { state: "done" } }));
  expect(h.published).toEqual([{ input: JSON.parse(edited), approvedBy: ben }]);

  const closed = await a.commands.cityItems.run({ sync: true });
  if (!closed.ok) throw new Error("city items unavailable");
  expect(closed.data.top).toBeUndefined();
  expect(closed.data.items[0]).toMatchObject({ id: card.id, state: "done" });
  expect(a.desk().items[0]?.outputs.at(-1)).toMatchObject({ kind: "published", approvedBy: ben });
});

test("a later card comes back after its reminder time, review drafts come first, and claimed items stay quiet", () => {
  const base = { about: {}, outputs: [], version: 1 } as const;
  const items = [
    { ...base, id: "recap", kind: "event_recap", title: "Recap", state: "new", updatedAt: 3 },
    { ...base, id: "check", kind: "event_preflight", title: "Check", state: "new", updatedAt: 1 },
    { ...base, id: "later", kind: "pending_review", title: "Later", state: "snoozed", remindAt: 50, updatedAt: 4 },
    { ...base, id: "mine", kind: "pending_review", title: "Mine", state: "doing", assignee: anna, updatedAt: 5 },
  ] as const;
  expect(topCityItem(items, 10)?.id).toBe("check");
  expect(topCityItem(items, 60)?.id).toBe("later");
  expect(
    topCityItem([...items, { ...base, id: "draft", kind: "scheduled_notice", title: "Draft", state: "review", updatedAt: 0 }], 60)?.id,
  ).toBe("draft");
  expect(topCityItem([items[3]], 60)).toBeUndefined();
});
