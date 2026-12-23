import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArchiveTranslations, Events, readTranslation, Takes, transcriptBytes } from "@pol/app-kit/kinds";
import { type AgentChatRequest, AgentStore, AgentToolsService, agentMeter, agentProvider, Config, ToolRegistry } from "@pol/svc-agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";
import { boardFixture, setupHarness } from "../../svc-venue/test/board-fixture.ts";
import { CityBoard } from "../src/board.ts";
import { openKernel } from "../src/kernel/index.ts";
import { registerCommissions, transcriptionDriver, translationDriver } from "../src/replay-service.ts";
import { required } from "../src/rules.ts";
import { RegistryStore } from "../src/store.ts";

test("Demos delegates a public recording, the sweep joins it, and Board verifies the published track before the Bot learns", async () => {
  const { h, board: venue, release, m, stop, translateCalls } = await boardFixture(true);
  release?.();
  stop();
  const dir = mkdtempSync(join(tmpdir(), "city-caption-"));
  const city = h.cityDid,
    owner = h.coordinator.did;
  const store = await AgentStore.open(":memory:");
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  const config = Config({ running: 2 });
  const { meter } = quota.register(agentMeter(config));
  const tools = new ToolRegistry();
  const caller = { asker: owner, to: city };
  const prompts: string[] = [];
  const practice = { name: "check-lines", lesson: "Check order after batching.", steps: ["Read the order before returning."] };
  const segs = [
    { t: 0, text: "การวัดแม่น้ำ" },
    { t: 10000, text: "สีฟ้า" },
  ];
  const chat = async (req: AgentChatRequest) => {
    const input = JSON.stringify(req.messages);
    prompts.push(input);
    const completion = { model: "test", tokens: 300, cut: false };
    if (prompts.length === 1) {
      expect(JSON.stringify(req.tools)).toContain("pol_archive_translate");
      return {
        ...completion,
        text: "",
        calls: [
          {
            id: "ask-city",
            type: "function" as const,
            function: { name: "pol_archive_translate", arguments: JSON.stringify({ href: m.href, language: "th" }) },
          },
        ],
      };
    }
    if (req.slot === "fast") return { ...completion, text: JSON.stringify(practice) };
    if (input.includes("river sensors")) return { ...completion, text: JSON.stringify({ segs }) };
    return { ...completion, text: "Your request is queued." };
  };
  const { runner, provider } = agentProvider({
    getSandbox: () => undefined,
    config,
    store,
    city,
    tools,
    meter,
    keys: new KeyState("mock"),
    is: (did) => did === owner,
    ledger: required(quota.ai),
    completer: { provider: "Mock", model: "test", chat },
  });
  const port = translationDriver(venue.translations);
  const board = new CityBoard({
    city,
    store: new RegistryStore(join(dir, "board.db"), city),
    kernel: openKernel(join(dir, "flow.db"), city),
    agents: runner.work,
    roster: store.rosters.forCity(city),
    services: [
      {
        ...port,
        manage(fn) {
          return port.manage((item) => (item.lang === "th" ? fn(item) : true));
        },
      },
    ],
    replay: venue,
    coordinators: () => [owner],
    now: Date.now,
  });
  onTestFinished(async () => {
    board.close();
    runner.dispose();
    await runner.drain();
    await store.close();
    quota.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  new AgentToolsService(h.root, tools, city);
  await h.root.use({
    name: "commissions",
    inject: ["tools", "cities"],
    apply(ctx) {
      registerCommissions(ctx, board.services);
    },
  });
  const before = board.snapshot(owner);
  const add = board.act(owner, "translator", { action: "addAgent", name: "Interpreter", duty: "Translate public captions." });
  const bot = required(add.agents.find((a) => !before.agents.some((b) => b.id === a.id))).id;
  board.act(owner, "save", {
    action: "saveService",
    revision: 0,
    id: "translation",
    service: { agentId: bot, budgetMicros: 40000, monthlyMicros: 80000 },
  });
  board.act(owner, "activate", { action: "enableService", id: "translation", revision: 1, confirmed: true });
  const { job } = await provider.call(
    "start",
    { ask: "Delegate Thai subtitles. Private note: mango.", bot: "pol", role: "general", plugins: ["archive"], uses: ["records"] },
    caller,
  );
  await runner.drain();
  const pending = store.getJob(String(job))?.pending;
  expect(pending?.tool).toBe("archive_translate");
  expect(board.services.progress(owner, { job: String(job) })).toHaveLength(0);
  await provider.call("approve", { job: String(job), callId: required(pending).callId, allow: true }, caller);
  await runner.drain();
  await h.engine.settled();
  const receipts = () => board.services.progress(owner, { job: String(job) });
  expect(receipts()).toMatchObject([{ language: "th", status: "queued", href: "" }]);
  const transcript = await store.transcript(required(store.getJob(String(job))));
  const results = transcript.events.filter((e) => e.kind === "tool_result").map((e) => JSON.parse(e.data));
  expect(results).toContainEqual(
    expect.objectContaining({
      tool: expect.stringMatching(/^(pol_)?archive_translate$/),
      callId: expect.any(String),
      result: expect.objectContaining({ receipt: expect.objectContaining({ id: required(receipts()[0]).id, job: String(job) }) }),
    }),
  );
  expect(board.snapshot(owner).tasks.filter((t) => t.ruleId === "translation")).toHaveLength(1);
  expect(store.listBotSkillFiles(city, city, bot)).toHaveLength(0);
  await board.tick();
  await runner.drain();
  await board.tick();
  expect(board.snapshot(owner).tasks[0]).toMatchObject({ status: "completed", agentId: bot });
  expect(receipts()).toMatchObject([{ href: m.href, status: "completed" }]);
  expect(await venue.translations.request(m.href, "th")).toMatchObject({ complete: true });
  await runner.drain();
  await board.tick();
  expect(prompts.filter((p) => p.includes("river sensors") && !p.includes("independently reviewing"))).toHaveLength(1);
  expect(prompts.filter((p) => p.includes("independently reviewing"))).toHaveLength(1);
  expect(board.snapshot(owner).tasks[0]?.charges).toHaveLength(2);
  expect(prompts.at(-1)).not.toContain("mango");
  expect(translateCalls).toEqual([]);
  expect(store.listBotSkillFiles(city, city, bot)).toHaveLength(1);
  expect(store.listBotSkillFiles(city, owner, "pol")).toHaveLength(0);
}, 20000);

test("Demos discovers transcription service, calls archive_transcribe, fills gaps into city arc/tr, and returns a verified link", async () => {
  const translateCalls: string[] = [];
  const h = await setupHarness({
    translateCalls,
    sttTokens: [{ text: "Recovered late segment from audio gap.", startMs: 10_000, endMs: 18_000, speaker: "1" }],
  });
  const venue = h.root.venueBoard;
  const dir = mkdtempSync(join(tmpdir(), "city-transcribe-"));
  const city = h.cityDid,
    owner = h.coordinator.did;
  const store = await AgentStore.open(":memory:");
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => [], aliases: () => new Map() },
  });
  const config = Config({ running: 2 });
  const { meter } = quota.register(agentMeter(config));
  const tools = new ToolRegistry();
  const caller = { asker: owner, to: city };

  const start = Date.now() - 240_000;
  const eventRef = `${owner}~ev-tr`;
  await h.deliver(h.coordinator, Events.type, "ev-tr", {
    title: "Long Talk",
    about: "",
    place: "Hall",
    start,
    end: start + 180_000,
    scope: "public",
  });
  const baseTr = h.makeBlob(transcriptBytes({ segs: [{ t: 1_000, d: 4_000, sp: "1", text: "Opening line." }] }));
  const audio = h.makeBlob(new Uint8Array([1, 2, 3, 4]), "audio/ogg");
  await h.deliver(h.speaker, Takes.type, "tk-tr", {
    event: eventRef,
    title: "Recording · Long Talk",
    start,
    end: start + 180_000,
    mime: "audio/ogg",
    parts: [{ n: 0, t0: 60_000, dur: 120_000, lv: "", mime: "audio/ogg", file: audio.cid.toString(), size: 4, blob: audio.ref }],
    text: { file: baseTr.cid.toString(), size: baseTr.bytes.byteLength, blob: baseTr.ref },
  });
  await baseTr.upload();
  await audio.upload();

  const board = new CityBoard({
    city,
    store: new RegistryStore(join(dir, "board.db"), city),
    kernel: openKernel(join(dir, "flow.db"), city),
    agents: {
      persist: async () => {},
      primary: () => undefined,
      primaryBinding: () => undefined,
      get: () => undefined,
      stop: () => undefined,
      submit() {
        throw new Error("Transcription should not submit LLM chat jobs");
      },
      reviewPractice() {
        throw new Error("Transcription should not run practice review");
      },
    },
    roster: store.rosters.forCity(city),
    services: [transcriptionDriver(venue.transcriptions)],
    replay: venue,
    coordinators: () => [owner],
    now: Date.now,
  });

  const targetHref = (await venue.scan(0))[0]?.href;
  if (!targetHref) throw new Error("Missing replay href");

  let step = 0;
  const chat = async (req: AgentChatRequest) => {
    const completion = { model: "test", tokens: 200, cut: false };
    step += 1;
    if (step === 1) {
      expect(JSON.stringify(req.tools)).toContain("pol_archive_transcribe");
      return {
        ...completion,
        text: "",
        calls: [{ id: "svc-list", type: "function" as const, function: { name: "pol_archive_services", arguments: "{}" } }],
      };
    }
    if (step === 2) {
      expect(JSON.stringify(req.messages)).toContain("Replay transcription");
      return {
        ...completion,
        text: "",
        calls: [
          {
            id: "ask-tr",
            type: "function" as const,
            function: { name: "pol_archive_transcribe", arguments: JSON.stringify({ href: targetHref }) },
          },
        ],
      };
    }
    return { ...completion, text: "Transcription queued." };
  };
  const { runner, provider } = agentProvider({
    getSandbox: () => undefined,
    config,
    store,
    city,
    tools,
    meter,
    keys: new KeyState("mock"),
    is: (did) => did === owner,
    ledger: required(quota.ai),
    completer: { provider: "Mock", model: "test", chat },
  });
  onTestFinished(async () => {
    board.close();
    runner.dispose();
    await runner.drain();
    await store.close();
    quota.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  new AgentToolsService(h.root, tools, city);
  await h.root.use({
    name: "commissions-tr",
    inject: ["tools", "cities"],
    apply(ctx) {
      registerCommissions(ctx, board.services);
    },
  });

  const before = board.snapshot(owner);
  const add = board.act(owner, "transcriber", { action: "addAgent", name: "Transcriber", duty: "Transcribe public audio." });
  const bot = required(add.agents.find((a) => !before.agents.some((b) => b.id === a.id))).id;
  board.act(owner, "save-tr", {
    action: "saveService",
    revision: 0,
    id: "transcription",
    service: { agentId: bot, budgetMicros: 40000, monthlyMicros: 80000 },
  });
  board.act(owner, "enable-tr", { action: "enableService", id: "transcription", revision: 1, confirmed: true });

  const { job } = await provider.call(
    "start",
    { ask: "Transcribe the missing audio on Long Talk.", bot: "pol", role: "general", plugins: ["archive"], uses: ["records"] },
    caller,
  );
  await runner.drain();
  const pending = store.getJob(String(job))?.pending;
  expect(pending?.tool).toBe("archive_transcribe");
  await provider.call("approve", { job: String(job), callId: required(pending).callId, allow: true }, caller);
  await runner.drain();
  await h.engine.settled();

  const receipts = () => board.services.progress(owner, { job: String(job) });
  expect(receipts()).toMatchObject([{ service: "transcription", language: "auto", status: "queued", href: "" }]);
  await board.tick();

  expect(board.snapshot(owner).tasks[0]).toMatchObject({ ruleId: "transcription", status: "completed", agentId: bot });
  expect(receipts()).toMatchObject([{ service: "transcription", language: "auto", status: "completed", href: targetHref }]);
  expect(await venue.transcriptions.request(targetHref)).toMatchObject({ complete: true });

  const gapRec = h.listCityRecords(ArchiveTranslations.type).find((r) => r.body.lang === "");
  expect(gapRec).toBeDefined();
  const bytes = gapRec ? await h.readBlob(String(gapRec.body.file)) : undefined;
  expect(bytes && readTranslation(bytes)?.segs).toEqual([{ t: 70_000, text: "Recovered late segment from audio gap." }]);
  expect(h.listCityRecords(Takes.type)).toHaveLength(0);
}, 20000);
