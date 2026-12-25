import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import type { DemosModel } from "../market/demos/src/model.ts";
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

  const faux = fauxProvider();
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
