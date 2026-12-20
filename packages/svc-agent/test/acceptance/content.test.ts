import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobSize, Storage } from "@pol/host";
import { asArray, asObject, CityServiceHub, defaultCityRoutes, KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { LocalDiskCheckpointStore } from "../../src/checkpoints.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createPiVm } from "../../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";
import { audit } from "./audit.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const titles = ["Public gardens", "Small libraries", "Shared kitchens"];
const pictures = [
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgSHkIAAGtAUZdJ/4+AAAAAElFTkSuQmCC",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNISXkIAALZAapAVR8qAAAAAElFTkSuQmCC",
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4kfIQAAQFAg5b9CgSAAAAAElFTkSuQmCC",
].map((s) => Buffer.from(s, "base64"));

async function seed(storage: Storage) {
  const signer = secretKeySigner(randomSecretKey());
  for (const [i, title] of titles.entries()) {
    const body = { title, text: "Volunteers tested a shift rota and invited feedback.", kind: "talk" };
    const cid = bodyCid(body);
    const header = await signRecord(
      { by: asker, to: city, type: "arc/item", key: "session-" + i, at: 100 + i, prev: [], body: cid },
      signer,
    );
    storage.write(() => {
      storage.catalog.add(recordCid(header), encode(header), header, false);
      storage.catalog.putBody(asker, cid, encode(body));
    }, 100 + i);
  }
}

function action(step: number, name: string, args: Record<string, unknown>) {
  return { id: "call_" + step + "_" + name, type: "function", function: { name: "pol_" + name, arguments: JSON.stringify(args) } };
}

function plan(step: number) {
  if (step === 1) return [action(step, "search_records", { type: "arc/item", limit: 8 })];
  if (step === 2) return [action(step, "ask_owner", { prompt: "What tone should I use?", options: ["Use field notes", "Use essays"] })];
  const i = Math.floor((step - 3) / 2);
  const title = titles[i];
  const picture = pictures[i];
  if (!title || !picture) return [];
  const key = "session-" + i;
  if (step % 2 === 1)
    return [
      action(step, "get_record", { by: asker, type: "arc/item", key }),
      action(step, "draw_illustration", { prompt: "The people behind " + title, aspect: "16:9" }),
    ];
  const blocks = [
    { kind: "paragraph", text: title + " volunteers tested a shift rota and invited feedback. Source " + asker + "/arc/item/" + key },
    { kind: "image", cid: Cid.of(RAW, picture).toString(), mime: "image/png", caption: title },
  ];
  return [action(step, "deliver_draft", { kind: "post_article", title, summary: title, body: { title, blocks } })];
}

test("a personal bot finishes three drafts after a fallback, a remount and a month boundary, with one bill per attempt", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 28, 2));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const root = mkdtempSync(join(tmpdir(), "pol-content-"));
  const path = join(root, "quota.sqlite");
  const agent = agentDbPath(root);
  let time = Date.UTC(2026, 11, 31, 23, 59);
  const now = () => time++;
  const quota = new Quota({
    ledger: new QuotaLedger(path),
    limits: memoryLimits(),
    now,
    ai: { city, roles: () => ["coordinator"], aliases: () => new Map() },
  });
  const storage = new Storage(root, { now });
  let unmount: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    await unmount?.();
    storage.close();
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing test ledger.");
  ledger.configure({ key: "coordinator", amount: 100_000_000, by: city, revision: 0 });
  ledger.configure({ key: city, amount: 0, by: asker, revision: 1 });
  ledger.bindPrice("image", () => 40_000);
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  await seed(storage);
  let attempts = 0,
    step = 0,
    images = 0;
  const invoice: { provider: string; receipt: string; micros: number }[] = [];
  const hub = new CityServiceHub({
    root,
    city,
    env: { DEEPSEEK_API_KEY: "stub", OPENROUTER_API_KEY: "stub" },
    fetcher: async (_url, opts) => {
      const body = asObject(JSON.parse(String(opts?.body)));
      if (++attempts === 1) return Response.json({ error: { message: "Busy" } }, { status: 429 });
      if (body?.prompt) {
        const picture = pictures[images++];
        if (!picture) throw new Error("Extra image request.");
        const id = "img-" + images;
        invoice.push({ provider: "openrouter", receipt: id, micros: 12000 });
        return Response.json({ id, data: [{ b64_json: picture.toString("base64") }], usage: { cost: 0.012 } });
      }
      const calls = plan(++step);
      if (step === 3) {
        const messages = (asArray(body?.messages) ?? []).filter((m) => asObject(m)?.role === "user" || asObject(m)?.role === "tool");
        expect(JSON.stringify(messages)).toContain("Use field notes");
      }
      const message = calls.length ? { content: "", tool_calls: calls } : { content: "Three illustrated articles are ready for review." };
      const id = "step-" + step;
      invoice.push({ provider: body?.model === "deepseek-flash" ? "deepseek" : "openrouter", receipt: id, micros: 22 });
      return Response.json({
        id,
        choices: [{ message: { role: "assistant", ...message }, finish_reason: calls.length ? "tool_calls" : "stop" }],
        usage: {
          prompt_tokens: 101,
          completion_tokens: 12,
          ...(body?.model === "deepseek-flash" ? { cost_usd: 0.000022 } : { cost: 0.000022 }),
        },
      });
    },
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "openai/gpt-4.1-mini", zdr: true }],
    },
  });
  async function mount() {
    await unmount?.();
    const store = await AgentStore.open(agent);
    const vm = createPiVm(join(root, "vm"));
    const sandbox = vm.sandbox();
    const tools = new ToolRegistry(
      createBuiltinTools({ storage, store, hub, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    );
    const { provider, runner, gate } = agentProvider({
      city,
      store,
      storage,
      config,
      meter,
      ledger,
      now,
      checkpoints: new LocalDiskCheckpointStore(root),
      tools,
      hub,
      keys: new KeyState("mock"),
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      is: () => true,
      completer: {
        provider: "mock",
        model: "unused",
        chat: async () => {
          throw new Error("Unexpected adapter.");
        },
      },
    });
    vm.attach(gate);
    unmount = async () => {
      runner.dispose();
      await store.close();
    };
    return { provider, runner };
  }
  const before = await mount();
  const request = {
    bot: "content",
    continueBot: true,
    owner: asker,
    role: "editor",
    id: "request-a",
    ask: "从最近的演讲里选三场，写成图文稿，附出处，先给我审",
  };
  const ctx = { asker, to: city };
  const { job } = await before.provider.call("start", request, ctx);
  if (typeof job !== "string") throw new Error("Missing job.");
  await before.runner.drain();
  const paused = await before.provider.call("get", { job, after: 0 }, ctx);
  expect(paused.state).toBe("waiting_approval");
  const callId = asObject(paused.question)?.callId;
  if (typeof callId !== "string") throw new Error("Missing question.");
  const december = { city, month: "2026-12", quota: path, root, now: time, invoice: invoice.slice() };
  const pending = await audit(december);
  expect(pending.cohort).toMatchObject({
    approvalWaitMs: { n: 0, p50: null, p95: null },
    accepted: 1,
    verified: 0,
    costPerVerified: null,
    attempts: 3,
    net: 44,
  });
  expect(pending.calendar).toMatchObject({ fallbacks: 1, accountMismatches: 0, net: 44 });
  expect(pending.supplier).toEqual({ matched: 2, missingOnInvoice: 0, missingInLedger: 0, mismatched: 0, matchedDelta: 0 });
  time = Date.UTC(2027, 0, 1);
  const { provider, runner } = await mount();
  expect((await provider.call("get", { job, after: 0 }, ctx)).state).toBe("waiting_approval");
  await provider.call("approve", { job, callId, allow: true, input: JSON.stringify({ answer: "Use field notes" }) }, ctx);
  await runner.drain();
  const done = await provider.call("get", { job, after: 0 }, ctx);
  expect(done.state).toBe("done");
  const drafts = asArray(done.deliverables) ?? [];
  expect(drafts).toHaveLength(3);
  for (const [i, picture] of pictures.entries()) {
    const draft = asObject(drafts[i]);
    expect(draft?.title).toBe(titles[i]);
    const blocks = asArray(asObject(JSON.parse(String(draft?.body)))?.blocks);
    expect(asObject(blocks?.[0])?.text).toContain("session-" + i);
    const cid = Cid.of(RAW, picture);
    expect(asObject(blocks?.[1])?.cid).toBe(cid.toString());
    expect(blobSize(root, cid)).toBe(picture.length);
  }
  expect((await provider.call("start", request, ctx)).job).toBe(job);
  await runner.drain();
  expect(attempts).toBe(13);
  expect(ledger.totals(city).used).toBe(0);
  expect(ledger.totals(asker).spent).toBe(36154);
  const finished = await audit({ ...december, now: time });
  expect(finished.calendar).toEqual(pending.calendar);
  expect((await audit({ ...december, city: "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb" })).cohort.accepted).toBe(0);
  expect(finished.cohort).toMatchObject({
    accepted: 1,
    verified: 1,
    resumed: 1,
    resumedVerified: 1,
    approvalWaitMs: { n: 1, p50: expect.any(Number), p95: expect.any(Number) },
    attempts: 13,
    net: 36198,
    costPerVerified: 36198,
    costPerDraft: 12066,
    drafts: 3,
    firstDraftMs: { n: 1 },
    finishedMs: { n: 1 },
  });
  expect(finished.cohort.approvalWaitMs.p50).toBeGreaterThan(59_000);
  expect(finished.cohort.approvalWaitMs.p95).toBeLessThan(61_000);
  const january = await audit({ ...december, month: "2027-01", now: time, invoice: invoice.slice(2) });
  expect(january.calendar).toMatchObject({ attempts: 10, accountMismatches: 0, net: 36154, estimated: 0 });
  expect(january.cohort.accepted).toBe(0);
  expect(january.cohort.approvalWaitMs.n).toBe(0);
  expect(january.breakdown).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ purpose: "image", attempts: 3, net: 36000 }),
      expect.objectContaining({ purpose: "writing", attempts: 7, net: 154, input: 707, output: 84 }),
    ]),
  );
  expect(january.supplier).toEqual({ matched: 10, missingOnInvoice: 0, missingInLedger: 0, mismatched: 0, matchedDelta: 0 });
  expect(JSON.stringify(finished)).not.toMatch(/did:zu|session-|Use field notes|img-|step-/);
});
