import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { start } from "@pol/app-kit/testing";
import { type BoardAction, CITY_REPLAY_AGENT, type PublicReplay } from "@pol/contract/svc/workflow";
import { cityKeys, deliver, madeBlobs, openBlob, Services, Storage, staticKeys } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { type AgentHostService, apply as applyDemos, Config } from "@pol/svc-city-mcp";
import { type MeterSpec, memoryLimits, type Provider, Quota, QuotaLedger } from "@pol/svc-kit";
import type { Cid, ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as demos from "../market/demos/src/index.ts";
import { type DemosModel, SIGNING_REQUEST } from "../market/demos/src/model.ts";
import { createPeerCommandBus, type PeerBusServices } from "../market/demos/test/peer-bus.ts";
import { CityBoard } from "../packages/svc-workflow/src/board.ts";
import { workflowProvider } from "../packages/svc-workflow/src/index.ts";
import { openKernel } from "../packages/svc-workflow/src/kernel/index.ts";
import { RegistryStore } from "../packages/svc-workflow/src/store.ts";

import { collectImportedBindings, memberPropName, parseModule, staticStringValue, walkAst } from "./ast.ts";

test("the zero-business-code srv-demos harness stays completely free of Pol domain packages and editorial command names", () => {
  const srvDir = join(import.meta.dirname, "../packages/srv-demos/src");
  const files = readdirSync(srvDir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  const violations: string[] = [];
  const forbiddenStrings = new Set([
    "event_materials",
    "garden_design",
    "publish_city_notice",
    "publish_city_archive",
    "post_article",
    "notice/post",
    "arc/item",
    "city-recap-",
  ]);
  for (const rel of files) {
    const full = join(srvDir, rel);
    const program = parseModule(readFileSync(full, "utf8"), full);
    for (const binding of collectImportedBindings(program).values()) {
      if (/^@pol\/(?:host|contract|svc-|app-)/.test(binding.source)) {
        violations.push(`${rel}: ${binding.source}`);
      }
    }
    walkAst(program, (node) => {
      const field = memberPropName(node);
      if (field && /^(?:recap[A-Z]|recap$|supersededRecapCheckpoint|cityEditorial|styledArticle)/.test(field)) {
        violations.push(`${rel}: ${field}`);
      }
      const literal = staticStringValue(node);
      if (literal && forbiddenStrings.has(literal)) {
        violations.push(`${rel}: ${literal}`);
      }
    });
  }
  expect(violations).toEqual([]);
});

const city = "did:zu:cccccccccccccccccccccccc";
const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const backup = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const actor = { asker: owner, to: city };

async function host() {
  const dir = mkdtempSync(join(tmpdir(), "pol-demos-loop-"));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => ["coordinator"], aliases: () => new Map() },
  });
  const storage = new Storage(dir);
  const services = new Services();
  const keys = staticKeys({});
  const ctx = new Context();
  Object.assign(ctx, {
    records: {
      storage,
      keys,
      dev: false,
      madeBlobs: (tag: string) => madeBlobs(storage, tag),
      openBlob: (cid: Cid) => openBlob(storage.root, cid),
      cityKeys: (c: string) => cityKeys(storage.root, c),
      deliver: (req: ValueMap) => deliver({ storage, keys }, req),
    },
    cities: {
      city: () => city,
      state: () => ({
        residents: new Set([owner, backup]),
        roles: new Map([
          [owner, new Set(["coordinator"])],
          [backup, new Set(["coordinator"])],
        ]),
        seatDids: new Map(),
        openSeats: new Map(),
      }),
      terms: () => [],
      putRecord: async () => ({ stat: "ok" }),
    },
    quota: { city: quota, meter: (spec: MeterSpec) => quota.register(spec).meter },
    svc: { services, provide: (c: string, p: Provider) => services.load(c, p) },
  });

  const faux = fauxProvider({ models: [{ id: "faux-vision", input: ["text", "image"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();
  faux.setResponses([
    () => fauxAssistantMessage(fauxText("The records disagree. Please confirm the edition.")),
    () => fauxAssistantMessage(fauxText("Checking both decks; please confirm the edition before attaching.")),
    () => fauxAssistantMessage(fauxText("Deck A and Deck B both overlap; confirm the edition to attach.")),
    () => fauxAssistantMessage(fauxText("Neither deck can be ruled out automatically; confirm the edition.")),
    () => fauxAssistantMessage(fauxText("Escalating to human coordinator to confirm the edition.")),
  ]);

  const openServer = DemosServer.open.bind(DemosServer);
  let demosServer!: DemosServer;
  vi.spyOn(DemosServer, "open").mockImplementation(async (options) => {
    demosServer = await openServer({
      ...options,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    return demosServer;
  });

  await applyDemos(ctx, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
  const demosHost = ctx.get("demos") as AgentHostService;
  const provider = services.get(city, "demos");
  if (!provider) throw new Error("Missing demos provider");

  const source: PublicReplay = {
    id: "replay",
    at: Date.now() - 1000,
    href: "/archive/b/replay",
    title: "Public talk",
    version: "1",
    slides: ["A", "B"],
    evidence: "Two public decks",
    state: "conflict",
  };
  const attach = vi.fn(async () => ({ href: source.href, evidence: "" }));
  const board = new CityBoard({
    city,
    agents: demosHost.work,
    roster: demosHost.cityRoster,
    kernel: openKernel(join(dir, "workflow.sqlite"), city),
    store: new RegistryStore(join(dir, "board.sqlite"), city),
    coordinators: () => [owner, backup],
    now: Date.now,
    replay: { scan: async () => [source], attach, editorial: () => [], manage: () => () => {} },
  });
  const workflow = workflowProvider(
    city,
    (id) => id === owner || id === backup,
    (me, command) => (command ? board.act(me, command.requestId, command.input) : board.snapshot(me)),
  );
  const device = start(demos, {
    me: owner,
    city,
    roles: ["coordinator"],
    services: {
      demos: async (call, input) => (await provider.call(call, input, actor)) as unknown as ValueMap,
      workflow: (call, input) => workflow.call(call, input, actor),
    },
  });
  onTestFinished(async () => {
    device.dispose();
    board.close();
    await demosServer.close();
    await ctx.fiber.dispose();
    storage.close();
    quota.ledger.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  await device.settle();
  return { model: device.model<DemosModel>("demos"), board, workflow, demosServer, provider, attach, device };
}

test("a public conflict reaches only the designated Demos work chat and a human reply never approves a write", async () => {
  const { model, board, workflow, demosServer, attach } = await host();
  const { workInbox, workDecision } = model.commands;
  const act = (input: BoardAction) => board.act(owner, randomUUID(), input);
  const inbox = async () => {
    const result = await workInbox.run({ cityId: city });
    if (!result.ok) throw Error(JSON.stringify(result.error));
    return result.data;
  };
  await board.tick();
  expect(await inbox()).toMatchObject({ primary: "demos", consent: false, items: [] });
  expect((await workDecision.run({ action: "consent", confirmed: true, id: "demos", enabled: true })).ok).toBe(true);
  act({
    action: "save",
    rule: {
      name: "Check slides",
      methodId: "replay",
      agentId: CITY_REPLAY_AGENT,
      reviewerId: CITY_REPLAY_AGENT,
      coordinator: owner,
      backup,
      time: "09:00",
      timeZone: "UTC",
      days: 7,
      trigger: "both",
      budgetMicros: 500000,
      monthlyMicros: 5000000,
      requireReview: false,
      autoAttach: true,
    },
  });
  for (const action of ["preview", "grant", "enable"]) {
    const rule = board.snapshot(owner).rules[0];
    if (!rule) throw Error("Missing rule");
    if (action !== "grant" || rule.grantRequired) act({ action, id: rule.id, revision: rule.revision, confirmed: true });
  }
  for (let n = 0; n < 30 && board.snapshot(owner).tasks[0]?.status !== "waiting_review"; n++) {
    await board.tick();
    for (const t of demosServer.engine.collab.listThreads(city)) {
      await demosServer.waitForThreadIdle(t.threadId);
    }
  }
  const pending = await inbox();
  expect(pending.tasks).toMatchObject([{ mine: true, status: "waiting_review" }]);
  expect(pending.items).toHaveLength(1);
  const room = pending.items[0];
  if (!room) throw Error("Missing work chat");
  expect(room.bot).toBe("demos");
  expect(room.messages.some((m) => m.text.includes("confirm the edition"))).toBe(true);
  expect(board.snapshot(backup).rooms).toEqual([]);
  const reply = { action: "reply" as const, confirmed: true, id: room.taskId, revision: room.revision, text: "I will check both decks." };
  await expect(workflow.call("act", { ...reply, requestId: randomUUID() }, { asker: backup, to: city })).rejects.toThrow();
  expect((await workDecision.run(reply)).ok).toBe(true);
  expect((await workDecision.run({ ...reply, action: "approve" })).ok).toBe(false);
  await board.tick();
  const updated = await inbox();
  expect(updated.items[0]?.messages.at(-1)).toMatchObject({ role: "human", text: reply.text });
  expect(updated.tasks[0]?.status).toBe("waiting_review");
  expect(attach).not.toHaveBeenCalled();
  expect(model.sources.state.getSnapshot().libraryTasks).toHaveLength(0);
});

const PNG_1X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"),
);
const PNG_2X1 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8DAwAAABQAB/6P8sQAAAABJRU5ErkJggg==", "base64"),
);
const PNG_1X2 = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAIAAAD91JpzAAAADUlEQVR4nGNgYGD4DwAAggEA/8b6XwAAAABJRU5ErkJggg==", "base64"),
);

async function openCutoverHost(responses: Array<(ctx: unknown) => ReturnType<typeof fauxAssistantMessage>>) {
  const dir = mkdtempSync(join(tmpdir(), "pol-t15-cutover-"));
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city, roles: () => ["coordinator"], aliases: () => new Map() },
  });
  const storage = new Storage(dir);
  const services = new Services();
  const keys = staticKeys({});
  const ctx = new Context();
  Object.assign(ctx, {
    records: {
      storage,
      keys,
      dev: false,
      madeBlobs: (tag: string) => madeBlobs(storage, tag),
      openBlob: (cid: Cid) => openBlob(storage.root, cid),
      cityKeys: (c: string) => cityKeys(storage.root, c),
      deliver: (req: ValueMap) => deliver({ storage, keys }, req),
    },
    cities: {
      city: () => city,
      state: () => ({
        residents: new Set([owner, backup]),
        roles: new Map([
          [owner, new Set(["coordinator"])],
          [backup, new Set(["resident"])],
        ]),
        seatDids: new Map(),
        openSeats: new Map(),
      }),
      terms: () => [],
      putRecord: async () => ({ stat: "ok" }),
    },
    quota: { city: quota, meter: (spec: MeterSpec) => quota.register(spec).meter },
    svc: { services, provide: (c: string, p: Provider) => services.load(c, p) },
  });

  const capturedContexts: unknown[] = [];
  const faux = fauxProvider({ models: [{ id: "faux-vision", input: ["text", "image"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel();
  faux.setResponses(
    responses.map((fn) => (c) => {
      capturedContexts.push(c);
      return fn(c);
    }),
  );

  const openServer = DemosServer.open.bind(DemosServer);
  let demosServer!: DemosServer;
  vi.spyOn(DemosServer, "open").mockImplementation(async (options) => {
    demosServer = await openServer({
      ...options,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });
    return demosServer;
  });

  await applyDemos(ctx, Config({ keyEnv: "POL_TEST_NO_KEY", exeTokenEnv: "POL_TEST_NO_TOKEN" }));
  const provider = services.get(city, "demos");
  if (!provider) throw new Error("Missing demos provider");

  let peer: PeerBusServices | undefined;
  const device = start(demos, {
    me: owner,
    city,
    residents: [owner, backup],
    roles: ["coordinator"],
    commandBus: createPeerCommandBus(() => peer!),
    services: {
      demos: async (call, input) => (await provider.call(call, input, actor)) as unknown as ValueMap,
    },
  });
  peer = device.ctx;
  device.seed(city, {
    type: "city/role",
    key: `coord-${owner}`,
    to: city,
    at: Date.now() - 10_000,
    body: { who: owner, kind: "coordinator", ok: true },
  });
  await device.settle();

  onTestFinished(async () => {
    device.dispose();
    await demosServer.close();
    await ctx.fiber.dispose();
    storage.close();
    quota.ledger.close();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  return { device, model: device.model<DemosModel>("demos"), demosServer, provider, storage, capturedContexts };
}

test("F2 end-to-end: >4 MiB chunked file, image attachment, and card feedback arrive in real DemosServer and model input", async () => {
  const { model, demosServer, capturedContexts } = await openCutoverHost([
    () => fauxAssistantMessage(fauxText("Inspected your chunked file, photo, and card feedback.")),
  ]);

  const chunkLimit = 4 * 1024 * 1024;
  const bigSize = chunkLimit + 256 * 1024;
  const bigBytes = new Uint8Array(bigSize);
  bigBytes.fill(0x41);
  const first = await model.uploadAttachment!({
    name: "big-report.bin",
    mime: "application/octet-stream",
    bytes: bigBytes.subarray(0, chunkLimit),
    bot: "demos",
    offset: 0,
    totalSize: bigSize,
    done: false,
    clientNonce: "f2-big-e2e",
  });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(first.data.complete).toBe(false);

  const second = await model.uploadAttachment!({
    name: "big-report.bin",
    mime: "application/octet-stream",
    bytes: bigBytes.subarray(chunkLimit),
    bot: "demos",
    uploadId: first.data.uploadId,
    offset: chunkLimit,
    totalSize: bigSize,
    done: true,
  });
  expect(second.ok).toBe(true);
  if (!second.ok) return;
  expect(second.data.complete).toBe(true);
  expect(second.data.artifactId).toBeTruthy();

  const img = await model.uploadAttachment!({
    name: "slide-photo.png",
    mime: "image/png",
    bytes: PNG_1X1,
    bot: "demos",
    clientNonce: "f2-img-e2e",
  });
  expect(img.ok).toBe(true);
  if (!img.ok) return;
  expect(img.data.artifactId).toBeTruthy();

  const thread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "F2 Thread", isHome: true });
  demosServer.engine.collab.appendMessage({
    threadId: thread.threadId,
    role: "user",
    authorId: owner,
    blocks: [{ kind: "text", text: "Prepare workshop options" }],
  });
  const optArt = demosServer.engine.artifactsAndQuestions.saveArtifact({
    ownerId: owner,
    threadId: thread.threadId,
    botId: "demos",
    name: "options.json",
    artifactKind: "report",
    mime: "application/json",
    description: "Workshop options",
    bytes: new TextEncoder().encode(JSON.stringify({ kind: "report", title: "Workshop options", text: "Pick a workshop slot." })),
  });
  expect((await model.commands.open.run({ job: thread.threadId })).ok).toBe(true);

  model.cards?.change({
    job: thread.threadId,
    surface: optArt.artifactId,
    action: "select",
    phase: "selected",
    choice: "Confirmed RSVP for Saturday workshop",
  });

  const sent = await model.commands.steer.run({
    job: thread.threadId,
    text: "Inspect uploaded binary, slide image, and RSVP feedback.",
    attachments: [
      {
        name: "big-report.bin",
        mime: "application/octet-stream",
        uploadId: second.data.uploadId,
        ...(second.data.artifactId ? { artifactId: second.data.artifactId } : {}),
      },
      {
        name: "slide-photo.png",
        mime: "image/png",
        uploadId: img.data.uploadId,
        ...(img.data.artifactId ? { artifactId: img.data.artifactId } : {}),
      },
    ],
  });
  expect(sent.ok).toBe(true);
  if (!sent.ok) return;
  await demosServer.waitForThreadIdle(sent.data.job);

  const listed = demosServer.engine.collab.listMessages(sent.data.job, undefined, 20);
  const userMsg = listed.messages.findLast((m) => m.role === "user");
  expect(userMsg?.blocks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "file", artifactId: second.data.artifactId, name: "big-report.bin", sizeBytes: bigSize }),
      expect.objectContaining({ kind: "image", artifactId: img.data.artifactId, name: "slide-photo.png", mime: "image/png" }),
      expect.objectContaining({ kind: "card_feedback" }),
    ]),
  );
  expect(capturedContexts.length).toBeGreaterThanOrEqual(1);
  const promptJson = JSON.stringify(capturedContexts[0]);
  expect(promptJson).toContain("big-report.bin");
  expect(promptJson).toContain('"type":"image"');
  expect(promptJson).toContain('"mimeType":"image/png"');
  expect(promptJson).toContain("Confirmed RSVP for Saturday workshop");
}, 20000);

test(">400 messages bidirectional paging and Passkey sign_failed roundtrip work against real DemosServer", async () => {
  const { model, demosServer, capturedContexts } = await openCutoverHost([
    () => fauxAssistantMessage(fauxText("Signing failed on device; nothing published.")),
  ]);

  const longThread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "Long history", isHome: false });
  for (let i = 1; i <= 420; i++) {
    demosServer.engine.collab.appendMessage({
      threadId: longThread.threadId,
      role: i % 2 === 1 ? "user" : "bot",
      ...(i % 2 === 1 ? { authorId: owner } : { authorBotId: "demos" }),
      blocks: [{ kind: "text", text: `History line #${i}` }],
    });
  }
  expect((await model.commands.open.run({ job: longThread.threadId })).ok).toBe(true);
  const firstPage = model.sources.state.getSnapshot().active;
  expect(firstPage?.hasMoreBefore).toBe(true);
  expect(firstPage?.entries?.at(-1)?.entryId).toBe(420);
  expect(firstPage?.entries?.[0]?.entryId ?? 0).toBeGreaterThan(1);

  let steps = 0;
  while (model.sources.state.getSnapshot().active?.hasMoreBefore && steps < 12) {
    expect(await model.loadEarlier!(longThread.threadId)).toBe(true);
    steps += 1;
  }
  const full = model.sources.state.getSnapshot().active;
  expect(full?.hasMoreBefore).toBeFalsy();
  expect(full?.entries?.length).toBe(420);
  expect(full?.entries?.[0]?.entryId).toBe(1);

  const signThread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "Sign test", isHome: false });
  demosServer.engine.collab.appendMessage({
    threadId: signThread.threadId,
    role: "user",
    authorId: owner,
    blocks: [{ kind: "text", text: "Publish unpermitted record" }],
  });
  const gated = (await demosServer.engine.toolGate.callMcpTool({
    scope: { ownerId: owner, askerId: owner, threadId: signThread.threadId, botId: "demos", conversationId: 1, forOwner: true },
    server: "pol",
    tool: "records_publish",
    args: { type: "site/work", key: "bad", body: { title: "Denied" } },
  })) as { status?: string; workId?: string };
  expect(gated.status).toBe("pending_device_work");
  const workId = String(gated.workId ?? "");
  expect(workId).toBeTruthy();
  demosServer.engine.collab.updateThreadMeta(signThread.threadId, { state: "waiting_input" });
  expect((await model.commands.open.run({ job: signThread.threadId })).ok).toBe(true);
  const failedSign = await model.commands.answer.run({ job: signThread.threadId, callId: workId, allow: true, choice: "" });
  expect(failedSign).toMatchObject({
    ok: false,
    error: { messageKey: expect.stringContaining("Nothing was published") },
  });
  await demosServer.waitForThreadIdle(signThread.threadId);

  const stored = demosServer.engine.toolGate.getDeviceWork(workId);
  expect(stored?.status).toBe("sign_failed");
  expect(stored?.signedPayloadJson).toBeUndefined();
  expect(stored?.errorReason).toContain("Nothing was published");
  expect(capturedContexts.length).toBeGreaterThanOrEqual(1);
  expect(JSON.stringify(capturedContexts[0])).toContain("signing failed");
}, 20000);

test("E:1291(1)&(2): draft revision vs active stop separation, and relative-path trilingual archive co-sign", async () => {
  const { device, model, demosServer, storage } = await openCutoverHost([
    () => fauxAssistantMessage(fauxText("Revised notice copy ready.")),
  ]);

  const revThread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "Revision check", isHome: false });
  const card1Res = (await demosServer.engine.toolGate.callMcpTool({
    scope: { ownerId: owner, askerId: owner, threadId: revThread.threadId, botId: "demos", conversationId: 1, forOwner: true },
    server: "pol",
    tool: "records_publish",
    args: { type: "notice/post", key: "townhall", body: { title: "Townhall v1", text: "Draft 1" } },
  })) as { workId?: string };
  const card1Id = String(card1Res.workId ?? "");
  expect(card1Id).toBeTruthy();
  expect(demosServer.devices.pending({ ownerId: owner, threadId: revThread.threadId }).map((w) => w.workId)).toEqual([card1Id]);
  await demosServer.threads.send({
    ownerId: owner,
    askerId: owner,
    threadId: revThread.threadId,
    botId: "demos",
    text: "Revise wording for townhall notice",
  });
  expect(demosServer.devices.pending({ ownerId: owner, threadId: revThread.threadId })).toEqual([]);
  expect(demosServer.engine.toolGate.getDeviceWork(card1Id)?.status).toBe("declined");
  await demosServer.waitForThreadIdle(revThread.threadId);
  expect(demosServer.engine.collab.getThread(revThread.threadId)?.state).toBe("idle");
  expect(demosServer.devices.pending({ ownerId: owner, threadId: revThread.threadId })).toEqual([]);
  const revCard = demosServer.engine.toolGate.getDeviceWork(card1Id);
  expect(revCard?.status).toBe("declined");
  expect(revCard?.signedPayloadJson).toBeUndefined();
  expect(revCard?.result).toBeUndefined();
  const revCardBlock = demosServer.engine.collab
    .listMessages(revThread.threadId)
    .messages.flatMap((m) => m.blocks)
    .find((b) => b.kind === "device_work" && b.workId === card1Id);
  expect(revCardBlock).toMatchObject({ kind: "device_work", workId: card1Id, status: "declined" });
  await expect(
    demosServer.devices.submit({
      workId: card1Id,
      outcome: "approved",
      actorId: owner,
      signedPayloadJson: JSON.stringify({ headerHex: "aa", bodyHex: "bb" }),
      grantScope: "publish",
    }),
  ).rejects.toThrow("This was already declined.");
  const revCardAfterApprove = demosServer.engine.toolGate.getDeviceWork(card1Id);
  expect(revCardAfterApprove?.status).toBe("declined");
  expect(revCardAfterApprove?.signedPayloadJson).toBeUndefined();
  expect(revCardAfterApprove?.result).toBeUndefined();
  expect(demosServer.devices.grants({ ownerId: owner })).toEqual([]);
  expect(storage.holders({ type: "notice/post" })).toEqual([]);
  expect(device.records("notice/post")).toEqual([]);

  const stopThread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "Stop check", isHome: false });
  const cardStopRes = (await demosServer.engine.toolGate.callMcpTool({
    scope: { ownerId: owner, askerId: owner, threadId: stopThread.threadId, botId: "demos", conversationId: 2, forOwner: true },
    server: "pol",
    tool: "records_publish",
    args: { type: "notice/post", key: "townhall-stop", body: { title: "Townhall stop", text: "Draft 2" } },
  })) as { workId?: string };
  const cardStopId = String(cardStopRes.workId ?? "");
  expect(cardStopId).toBeTruthy();
  expect(demosServer.devices.pending({ ownerId: owner, threadId: stopThread.threadId }).map((w) => w.workId)).toEqual([cardStopId]);
  expect((await demosServer.threads.stop({ threadId: stopThread.threadId })).state).toBe("stopped");
  expect(demosServer.engine.toolGate.getDeviceWork(cardStopId)?.status).toBe("declined");
  await expect(demosServer.devices.submit({ workId: cardStopId, outcome: "approved", actorId: owner })).rejects.toThrow(
    "This was already declined.",
  );

  const eventRef = `${city}~rel-img-talk`;
  const workSlug = "rel-img-trilingual";
  device.seed(city, {
    type: "ev/event",
    key: "rel-img-talk",
    to: city,
    at: Date.now() - 5_000,
    body: {
      title: "Relative Image Talk",
      start: Date.now() - 4_000,
      end: Date.now() - 2_000,
      place: "Hall",
      about: "Images",
      agenda: [{ at: Date.now() - 4_000, title: "Talk", who: "Dr. Lin", by: backup }],
    },
  });
  const wsDir = demosServer.engine.vmPool.botWorkspaceDir(owner, "demos");
  mkdirSync(join(wsDir, "work", "deck"), { recursive: true });
  mkdirSync(join(wsDir, "inputs"), { recursive: true });
  writeFileSync(join(wsDir, "work", "deck", "slide-03.png"), PNG_2X1);
  writeFileSync(join(wsDir, "inputs", "room-01.png"), PNG_1X2);

  const triThread = demosServer.threads.create({ ownerId: owner, botId: "demos", title: "Trilingual", isHome: false });
  demosServer.engine.collab.appendMessage({
    threadId: triThread.threadId,
    role: "user",
    authorId: owner,
    blocks: [{ kind: "text", text: "Create trilingual recap" }],
  });
  demosServer.engine.artifactsAndQuestions.saveArtifact({
    ownerId: owner,
    threadId: triThread.threadId,
    botId: "demos",
    name: "recap-pack.json",
    artifactKind: "recap",
    mime: "application/json",
    description: "Trilingual recap",
    bytes: new TextEncoder().encode(
      JSON.stringify({
        workKind: "recap",
        work: workSlug,
        eventRef,
        speakers: ["Dr. Lin"],
        editions: [
          {
            lang: "en",
            title: "Reserve",
            lead: "Lead EN",
            markdown: "# Reserve\n\n## Core\n\nText EN\n\n![S3](work/deck/slide-03.png)\n\n![Room](inputs/room-01.png)",
          },
          {
            lang: "zh-Hans",
            title: "储备",
            lead: "导语",
            markdown: "# 储备\n\n## 核心\n\n正文\n\n![幻灯](work/deck/slide-03.png)\n\n![现场](inputs/room-01.png)",
          },
          {
            lang: "th",
            title: "สำรอง",
            lead: "นำเรื่อง",
            markdown: "# สำรอง\n\n## หลัก\n\nเนื้อหา\n\n![สไลด์](work/deck/slide-03.png)\n\n![ห้อง](inputs/room-01.png)",
          },
        ],
      }),
    ),
  });

  expect((await model.commands.open.run({ job: triThread.threadId })).ok).toBe(true);
  const task = model.sources.state.getSnapshot().active;
  expect(task?.deliverables).toHaveLength(3);
  const enDraft = task!.deliverables.find((d) => d.id.endsWith(":en"))!;
  expect(enDraft.blobs.map((b) => b.path)).toEqual(["work/deck/slide-03.png", "inputs/room-01.png"]);
  for (const b of enDraft.blobs) {
    const opened = await openBlob(storage.root, (await import("@pol/zu")).Cid.parse(b.cid));
    expect(opened).toBeDefined();
    if (!opened) continue;
    const buf = Buffer.alloc(opened.size);
    await opened.file.read(buf, 0, opened.size, 0);
    await opened.file.close();
    await device.ctx.files.put(new Uint8Array(buf), b.mime);
  }
  const adopted = await model.commands.adopt.run({ job: triThread.threadId, deliverableId: enDraft.id, target: "archive_item" });
  expect(adopted.ok).toBe(true);
  expect(
    device
      .records("arc/article")
      .map((r) => r.header.key)
      .sort(),
  ).toEqual([`recap-${workSlug}:en`, `recap-${workSlug}:th`, `recap-${workSlug}:zh-Hans`]);
  expect(device.records("arc/file")).toHaveLength(2);
}, 20000);

test("zero retired svc.demos v1 calls or legacy contract aliases remain across apps, packages, market, and scripts", () => {
  const repoRoot = join(import.meta.dirname, "..");
  const RETIRED_CALLS = new Set([
    "start",
    "say",
    "view",
    "get",
    "list",
    "approve",
    "stop",
    "entries",
    "upload",
    "receipt",
    "state",
    "key",
    "roster-read",
    "roster-save",
    "bots-status",
    "bot-home",
    "routine-list",
    "routine-save",
    "routine-delete",
    "routine-run",
    "memory-delete",
    "skill-list",
    "skill-save",
    "skill-delete",
    "mail-list",
    "mail-act",
    "im-list",
    "im-guide",
    "im-confirm",
    "im-connect",
    "im-toggle",
    "im-disconnect",
    "restore",
    "checkpoints",
    "budget",
    "allowance",
    "city-pass-issue",
    "city-pass-revoke",
    "city-pass-list",
    "city-bot-list",
    "city-bot-save",
  ]);
  const RETIRED_SYMBOLS = new Set([
    "AGENT_SERVICE",
    "PolTurnEntry",
    "PolTurnEntryKind",
    "AgentViewSnapshot",
    "AgentViewMeta",
    "AgentEntriesPage",
    "LiveToolSlot",
    "AgentLiveState",
    "QueuedInputItem",
    "RecapProvenance",
    "AgentImPlatformId",
    "AgentImChannelStatus",
    "AgentSkill",
    "AgentMail",
  ]);
  const SYMBOL_EXEMPT = new Set(["packages/contract/test/agent.test.ts", "scripts/demos-agent-loop.test.ts", "scripts/check-docs.ts"]);
  const CALL_EXEMPT = new Set([
    "packages/contract/test/agent.test.ts",
    "scripts/demos-agent-loop.test.ts",
    "packages/app-kit/src/outbox.ts",
    "packages/app-kit/test/comm-infra.test.ts",
    "packages/svc-city-mcp/src/index.ts",
    "packages/svc-city-mcp/src/pol-mcp.ts",
    "apps/cli/test/agent-cli.test.ts",
  ]);
  const scanRoots = ["apps", "packages", "market", "scripts"];
  const violations: string[] = [];

  for (const rootDir of scanRoots) {
    const absRoot = join(repoRoot, rootDir);
    const entries = readdirSync(absRoot, { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.(?:ts|tsx)$/.test(f) && !f.includes("node_modules") && !f.includes("/dist/") && !f.startsWith("dist/"),
    );
    for (const rel of entries) {
      const fullRel = `${rootDir}/${rel}`.replace(/\\/g, "/");
      const text = readFileSync(join(absRoot, rel), "utf8");
      if (!SYMBOL_EXEMPT.has(fullRel)) {
        for (const sym of RETIRED_SYMBOLS) {
          if (new RegExp(`\\b${sym}\\b`).test(text)) {
            violations.push(`${fullRel}: retired symbol ${sym}`);
          }
        }
      }
      if (CALL_EXEMPT.has(fullRel)) continue;
      const isDemosConsumer =
        fullRel.startsWith("market/demos/") ||
        fullRel === "scripts/agent-eval/reply-style/pol.ts" ||
        /\bsvc\.demos\b|@pol\/contract\/svc\/demos/.test(text);
      if (!isDemosConsumer) continue;
      let program: ReturnType<typeof parseModule>;
      try {
        program = parseModule(text, fullRel);
      } catch {
        continue;
      }
      walkAst(program, (node) => {
        if (node.type !== "CallExpression") return;
        const callee = node.callee as
          | { type?: string; object?: { type?: string; name?: string; property?: { name?: string } }; property?: { name?: string } }
          | undefined;
        if (callee?.type !== "MemberExpression") return;
        const method = memberPropName(callee as never);
        if (method !== "call" && method !== "watch") return;
        const objName = callee.object?.type === "Identifier" ? callee.object.name : callee.object?.property?.name;
        if (
          objName &&
          /^(?:work|workflow|workflowClient|wf|svc|service|city|post|archive|events|garden|bulletin|spaces|board)$/i.test(objName)
        )
          return;
        const args = (node.arguments as unknown[]) ?? [];
        const callName = staticStringValue(args[0] as never);
        if (callName && RETIRED_CALLS.has(callName)) {
          violations.push(`${fullRel}: retired svc.demos.${method}("${callName}")`);
        }
      });
    }
  }
  expect(violations).toEqual([]);
});
