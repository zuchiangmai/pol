import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { ArchiveTranslations, Events, readTranslation, Takes, transcriptBytes } from "@pol/app-kit/kinds";
import { SvcRegistry } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { type AgentHostService, apply as applyDemos, Config } from "@pol/svc-city-mcp";
import { expect, onTestFinished, test, vi } from "vitest";
import { boardFixture, setupHarness } from "../../svc-venue/test/board-fixture.ts";
import { CityBoard } from "../src/board.ts";
import { openKernel } from "../src/kernel/index.ts";
import { registerCommissions, transcriptionDriver, translationDriver } from "../src/replay-service.ts";
import { required } from "../src/rules.ts";
import { RegistryStore } from "../src/store.ts";

test("Demos delegates a public recording via Pol MCP, the sweep joins it, and Board verifies the published track", async () => {
  const { h, board: venue, release, m, stop, translateCalls } = await boardFixture(true);
  release?.();
  stop();
  const dir = mkdtempSync(join(tmpdir(), "city-caption-"));
  const city = h.cityDid;
  const owner = h.coordinator.did;
  const svc = new SvcRegistry(h.root);

  const segs = [
    { t: 0, text: "การวัดแม่น้ำ" },
    { t: 10000, text: "สีฟ้า" },
  ];
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();
  let callIndex = 0;
  faux.setResponses([
    () => {
      callIndex += 1;
      if (callIndex === 1) {
        return fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `return await mcp({ action: "call", server: "pol", tool: "plugin_archive_translate", args: { href: ${JSON.stringify(m.href)}, language: "th" } });`,
          }),
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage(fauxText("Your request is queued."));
    },
    (context) => {
      const txt = JSON.stringify(context.messages);
      if (txt.includes("river sensors")) {
        return fauxAssistantMessage(fauxText(JSON.stringify({ segs })));
      }
      return fauxAssistantMessage(fauxText("Your request is queued."));
    },
    () => fauxAssistantMessage(fauxText(JSON.stringify({ segs }))),
    () => fauxAssistantMessage(fauxText(JSON.stringify({ segs }))),
  ]);

  let demosServer!: DemosServer;
  const openServer = DemosServer.open.bind(DemosServer);
  vi.spyOn(DemosServer, "open").mockImplementation(async (options) => {
    demosServer = await openServer({
      ...options,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    return demosServer;
  });

  await applyDemos(h.root, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
  const demosHost = h.root.get("demos") as AgentHostService;
  const provider = svc.services.get(city, "demos");
  if (!provider) throw new Error("Missing demos provider");

  const port = translationDriver(venue.translations);
  const board = new CityBoard({
    city,
    store: new RegistryStore(join(dir, "board.db"), city),
    kernel: openKernel(join(dir, "flow.db"), city),
    agents: demosHost.work,
    roster: demosHost.cityRoster,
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
    await demosServer.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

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

  const caller = { asker: owner, to: city };
  const started = await provider.call("threads-send", { text: "Delegate Thai subtitles.", bot: "demos" }, caller);
  const job = String(started.threadId);
  await demosServer.waitForThreadIdle(job);

  const pending1 = (await provider.call("devices-pending", { threadId: job }, caller)) as {
    items: { workId: string; action: string }[];
  };
  const work1 = required(pending1.items[0]);
  expect(work1.action).toContain("plugin_archive_translate");
  expect(board.services.progress(owner, { job })).toHaveLength(0);

  await provider.call("devices-submit", { workId: work1.workId, approve: true }, caller);
  await demosServer.waitForThreadIdle(job);
  await h.engine.settled();

  const receipts = () => board.services.progress(owner, { job });
  expect(receipts()).toMatchObject([{ language: "th", status: "queued", href: "" }]);
  expect(board.snapshot(owner).tasks.filter((t) => t.ruleId === "translation")).toHaveLength(1);

  for (let i = 0; i < 10 && board.snapshot(owner).tasks[0]?.status !== "completed"; i++) {
    await board.tick();
    for (const t of demosServer.engine.collab.listThreads(city)) {
      await demosServer.waitForThreadIdle(t.threadId);
    }
  }
  expect(board.snapshot(owner).tasks[0]).toMatchObject({ status: "completed", agentId: bot });
  expect(receipts()).toMatchObject([{ href: m.href, status: "completed" }]);
  expect(await venue.translations.request(m.href, "th")).toMatchObject({ complete: true });
  expect(translateCalls).toEqual([]);
}, 20000);

test("Demos discovers transcription service via Pol MCP, calls archive_transcribe, and fills gaps into city arc/tr", async () => {
  const translateCalls: string[] = [];
  const h = await setupHarness({
    translateCalls,
    sttTokens: [{ text: "Recovered late segment from audio gap.", startMs: 10_000, endMs: 18_000, speaker: "1" }],
  });
  const venue = h.root.venueBoard;
  const dir = mkdtempSync(join(tmpdir(), "city-transcribe-"));
  const city = h.cityDid;
  const owner = h.coordinator.did;
  const svc = new SvcRegistry(h.root);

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

  const targetHref = (await venue.scan(0))[0]?.href;
  if (!targetHref) throw new Error("Missing replay href");

  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("codemode", {
        code: `
          const listed = await mcp({ action: "call", server: "pol", tool: "plugin_archive_services", args: {} });
          const queued = await mcp({ action: "call", server: "pol", tool: "plugin_archive_transcribe", args: { href: ${JSON.stringify(targetHref)} } });
          return { listed: listed.text, queued };
        `,
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(fauxText("Transcription queued.")),
    fauxAssistantMessage(fauxText("Transcription queued.")),
  ]);

  let demosServer!: DemosServer;
  const openServer = DemosServer.open.bind(DemosServer);
  vi.spyOn(DemosServer, "open").mockImplementation(async (options) => {
    demosServer = await openServer({
      ...options,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    return demosServer;
  });

  await applyDemos(h.root, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
  const demosHost = h.root.get("demos") as AgentHostService;
  const provider = svc.services.get(city, "demos");
  if (!provider) throw new Error("Missing demos provider");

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
    roster: demosHost.cityRoster,
    services: [transcriptionDriver(venue.transcriptions)],
    replay: venue,
    coordinators: () => [owner],
    now: Date.now,
  });

  onTestFinished(async () => {
    board.close();
    await demosServer.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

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

  const caller = { asker: owner, to: city };
  const started = await provider.call("threads-send", { text: "Transcribe the missing audio on Long Talk.", bot: "demos" }, caller);
  const job = String(started.threadId);
  await demosServer.waitForThreadIdle(job);

  const pending1 = (await provider.call("devices-pending", { threadId: job }, caller)) as {
    items: { workId: string; action: string }[];
  };
  const work1 = required(pending1.items[0]);
  expect(work1.action).toContain("plugin_archive_transcribe");
  await provider.call("devices-submit", { workId: work1.workId, approve: true }, caller);
  await demosServer.waitForThreadIdle(job);
  await h.engine.settled();

  const receipts = () => board.services.progress(owner, { job });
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
