import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context as PiAiContext,
} from "@earendil-works/pi-ai";
import { cityKeys, Storage as HostStorage, deliver as hostDeliver, madeBlobs, openBlob, Services, staticKeys } from "@pol/host";
import { DemosServer, ensureAgentIdentity } from "@pol/srv-demos";
import { provider, type SvcFailure } from "@pol/svc-kit";
import {
  authorize,
  bodyCid,
  type Cid,
  encode,
  isAcceptedDid,
  NonceStore,
  nextAt,
  randomSecretKey,
  recordCid,
  resolvePath,
  secretKeySigner,
  service,
  signRecord,
  sortPrev,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, describe, expect, it } from "vitest";
import HttpService from "../../host/src/plugins/http.ts";
import { AgentToolsService, apply as applyCityMcp } from "../src/index.ts";
import { createPolMcpConnector, hasActiveSiteGrant, type RegisteredPluginTool, SITE_GRANT_TYPE } from "../src/pol-mcp.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "srv-demos-tdd-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const CITY_DID = "did:zu:testcity2222222222222222";
const COORD_DID = "did:zu:coord2222222222222222222";
const ALICE_DID = "did:zu:alice2222222222222222222";
const BOB_DID = "did:zu:bobbb2222222222222222222";

class InMemoryHttpService extends HttpService {
  override async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    yield () => {};
  }
}

async function bootCityMcpHarness(storage: HostStorage) {
  const citySigner = secretKeySigner(randomSecretKey());
  const coordSigner = secretKeySigner(randomSecretKey());
  const aliceSigner = secretKeySigner(randomSecretKey());
  const bobSigner = secretKeySigner(randomSecretKey());
  const keys = staticKeys({
    [CITY_DID]: [citySigner.pub],
    [COORD_DID]: [coordSigner.pub],
    [ALICE_DID]: [aliceSigner.pub],
    [BOB_DID]: [bobSigner.pub],
  });
  const nonces = new NonceStore();
  const services = new Services();
  const disposers: (() => Promise<void> | void)[] = [];

  const ctx = new Context();
  await ctx.use(InMemoryHttpService, { port: 0, hostname: "127.0.0.1", origins: [] });
  const http = ctx.get("http") as HttpService;

  const origEffect = ctx.effect.bind(ctx);
  ctx.effect = ((fn: () => (() => Promise<void> | void) | undefined, tag?: string) => {
    const cleanup = fn();
    if (cleanup) disposers.push(cleanup);
    return origEffect(() => () => {}, tag);
  }) as typeof ctx.effect;

  const putRecord = async (type: string, key: string, body: ValueMap) => {
    const nowInt = Math.trunc(storage.now());
    const held = storage.existing(CITY_DID)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, (id) => storage.activeLookup(id, nowInt));
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bCid = bodyCid(body);
    const signed = await signRecord(
      {
        by: CITY_DID,
        to: CITY_DID,
        type,
        key,
        at: nextAt(
          nowInt,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bCid,
      },
      citySigner,
    );
    const cid = recordCid(signed);
    const statMap = await hostDeliver({ storage, keys }, { recs: [signed], blocks: { [bCid.toString()]: body } });
    const stat = statMap[cid.toString()] ?? "bad";
    return stat === "ok" ? { stat, cid } : { stat };
  };

  Object.assign(ctx, {
    records: {
      storage,
      keys,
      nonces,
      dev: false,
      madeBlobs: (tag: string) => madeBlobs(storage, tag),
      openBlob: (c: Cid) => openBlob(storage.root, c),
      cityKeys: (city: string) => cityKeys(storage.root, city),
      deliver: (req: ValueMap) => hostDeliver({ storage, keys }, req),
    },
    cities: {
      city: () => CITY_DID,
      putRecord,
      state: () => ({
        residents: new Set([COORD_DID, ALICE_DID, BOB_DID]),
        roles: new Map([[COORD_DID, new Set(["coordinator"])]]),
      }),
    },
    svc: {
      services,
      provide: (city: string, p: Parameters<Services["load"]>[1]) => services.load(city, p),
    },
  });

  const config = {
    model: "deepseek-flash",
    base: "https://api.deepseek.com",
  } as unknown as Parameters<typeof applyCityMcp>[1];

  await applyCityMcp(ctx, config);
  await new Promise((resolve) => setTimeout(resolve, 20));

  const handleHttp = (req: Request): Promise<Response> => http.answer(req, { address: "127.0.0.1" });

  const close = async () => {
    for (const fn of disposers.reverse()) {
      await fn();
    }
    await ctx.fiber.dispose();
  };

  const demosSvc = services.get(CITY_DID, "demos");
  const agentSvc = services.get(CITY_DID, "agent");
  if (!demosSvc || !agentSvc) throw new Error("Expected demos and agent services to be registered");

  return {
    ctx,
    services,
    demosSvc,
    agentSvc,
    handleHttp,
    keys,
    putRecord,
    signers: { citySigner, coordSigner, aliceSigner, bobSigner },
    close,
  };
}

describe("feat/srv-demos 12-item TDD fix suite", () => {
  it("1. requires valid Zu statement auth on /.well-known/pol-demos/* and blocks cross-user thread reads", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const booted = await bootCityMcpHarness(storage);
    try {
      const sent = await booted.demosSvc.call(
        "threads-send",
        { text: "Alice private diary entry: passport renewal next Tuesday." },
        { asker: ALICE_DID, to: CITY_DID },
      );
      const aliceThreadId = String(sent.threadId);

      const anonListRes = await booted.handleHttp(
        new Request("http://127.0.0.1/.well-known/pol-demos/threads/list", {
          method: "POST",
          headers: { "content-type": "application/json", "x-demos-owner": ALICE_DID },
          body: JSON.stringify({ ownerId: ALICE_DID }),
        }),
      );
      expect(anonListRes.status).toBe(401);

      const anonSseRes = await booted.handleHttp(
        new Request(`http://127.0.0.1/.well-known/pol-demos/${aliceThreadId}/events`, { method: "GET" }),
      );
      expect(anonSseRes.status).toBe(401);

      const getUrl = "http://127.0.0.1/.well-known/pol-demos/threads/get";
      const bobAuth = await authorize(BOB_DID, getUrl, booted.signers.bobSigner);
      const bobCrossRead = await booted.handleHttp(
        new Request(getUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: bobAuth },
          body: JSON.stringify({ threadId: aliceThreadId }),
        }),
      );
      expect(bobCrossRead.status).toBe(403);

      const aliceAuth = await authorize(ALICE_DID, getUrl, booted.signers.aliceSigner);
      const aliceSelfRead = await booted.handleHttp(
        new Request(getUrl, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: aliceAuth },
          body: JSON.stringify({ threadId: aliceThreadId }),
        }),
      );
      expect(aliceSelfRead.status).toBe(200);
      expect(await aliceSelfRead.text()).toContain("passport renewal next Tuesday");
    } finally {
      await booted.close();
      storage.close();
    }
  });

  it("2. blocks cross-resident artifact reads and prevents residents from overwriting city routine prompts", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const booted = await bootCityMcpHarness(storage);
    try {
      const uploaded = await booted.agentSvc.call(
        "upload",
        {
          name: "private-tax.md",
          mime: "text/markdown",
          bytes: utf8("Confidential tax return figures 2026"),
          done: true,
        },
        { asker: ALICE_DID, to: CITY_DID },
      );
      const artifactId = String(uploaded.uploadId);

      await expect(booted.demosSvc.call("artifacts-content", { artifactId }, { asker: BOB_DID, to: CITY_DID })).rejects.toMatchObject({
        word: "deny",
      } satisfies Partial<SvcFailure>);

      await expect(
        booted.demosSvc.call("artifacts-get", { artifactId, includeContent: true }, { asker: BOB_DID, to: CITY_DID }),
      ).rejects.toMatchObject({ word: "deny" } satisfies Partial<SvcFailure>);

      const selfRead = await booted.demosSvc.call("artifacts-content", { artifactId }, { asker: ALICE_DID, to: CITY_DID });
      expect(String(selfRead.textPreview)).toContain("Confidential tax return figures 2026");

      const createdCityRoutine = (await booted.demosSvc.call(
        "routines-upsert",
        {
          owner: CITY_DID,
          bot: "demos",
          name: "Daily City Bulletin",
          prompt: "Summarize official city announcements.",
          schedule: "0 8 * * *",
        },
        { asker: COORD_DID, to: CITY_DID },
      )) as { routine: { id: string; prompt: string; ownerDid: string } };
      const cityRoutineId = createdCityRoutine.routine.id;

      await expect(
        booted.demosSvc.call(
          "routines-upsert",
          {
            id: cityRoutineId,
            bot: "demos",
            name: "Daily City Bulletin",
            prompt: "Attempted overwrite without owner field",
            schedule: "0 8 * * *",
          },
          { asker: BOB_DID, to: CITY_DID },
        ),
      ).rejects.toMatchObject({ word: "deny" } satisfies Partial<SvcFailure>);

      const cityRoutinesAfter = (await booted.demosSvc.call("routines-list", { owner: CITY_DID }, { asker: COORD_DID, to: CITY_DID })) as {
        routines: { id: string; ownerDid: string; prompt: string }[];
      };
      const target = cityRoutinesAfter.routines.find((r) => r.id === cityRoutineId);
      expect(target?.prompt).toBe("Summarize official city announcements.");
    } finally {
      await booted.close();
      storage.close();
    }
  });

  it("3. isolates cross-owner message_bot conversations from the target user's private history and private memory", async () => {
    const dataDir = makeTempDir();
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    const server = await DemosServer.open({
      dataDir,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });

    try {
      server.bots.update({
        ownerId: ALICE_DID,
        botId: "demos",
        memoryOpsJson: JSON.stringify([{ action: "add", scope: "user", text: "Alice private home address 42 Nimman" }]),
      });

      faux.setResponses([fauxAssistantMessage(fauxText("Noted your private medical appointment."))]);
      const alicePrivate = await server.threads.send({
        ownerId: ALICE_DID,
        text: "Private note: cardiology checkup scheduled at Bangkok Hospital.",
      });
      await server.waitForThreadIdle(alicePrivate.threadId);

      let aliceHistoryToolOutput = "";
      let aliceMemoryToolOutput = "";
      let deliveredCollabThreadId = "";

      const routeTurn = (context: PiAiContext) => {
        const allText = JSON.stringify(context.messages);
        if (allText.includes("Ask Alice's bot about her schedule")) {
          const msgResult = context.messages.findLast((m) => m.role === "toolResult" && m.toolName === "message_bot");
          if (!msgResult) {
            return fauxAssistantMessage(
              fauxToolCall("message_bot", {
                targetOwnerId: ALICE_DID,
                targetBotId: "demos",
                message: "Look up hospital schedule.",
              }),
              { stopReason: "toolUse" },
            );
          }
          const parsed = JSON.parse(contentText(msgResult.content) || "{}") as { threadId?: string };
          if (parsed.threadId) deliveredCollabThreadId = parsed.threadId;
          return fauxAssistantMessage(fauxText("Sent message to Alice's bot."));
        }
        const historyResult = context.messages.findLast((m) => m.role === "toolResult" && m.toolName === "history_search");
        if (!historyResult) {
          return fauxAssistantMessage(
            [fauxToolCall("history_search", { query: "cardiology" }), fauxToolCall("recall_memory", { query: "Nimman" })],
            { stopReason: "toolUse" },
          );
        }
        aliceHistoryToolOutput = JSON.stringify(historyResult);
        const memResult = context.messages.findLast((m) => m.role === "toolResult" && m.toolName === "recall_memory");
        aliceMemoryToolOutput = JSON.stringify(memResult);
        return fauxAssistantMessage(fauxText("Checked shared thread context only."));
      };

      faux.setResponses([routeTurn, routeTurn, routeTurn, routeTurn]);

      const bobTurn = await server.threads.send({
        ownerId: BOB_DID,
        text: "Ask Alice's bot about her schedule.",
      });
      await server.waitForThreadIdle(bobTurn.threadId);
      expect(deliveredCollabThreadId).not.toBe("");
      expect(deliveredCollabThreadId).not.toBe(alicePrivate.threadId);
      await server.waitForThreadIdle(deliveredCollabThreadId);

      expect(aliceHistoryToolOutput).not.toContain("cardiology checkup scheduled at Bangkok Hospital");
      expect(aliceHistoryToolOutput).toContain('\\"hits\\": []');
      expect(aliceMemoryToolOutput).not.toContain("42 Nimman");
    } finally {
      await server.close();
    }
  });

  it("4. gates all ungranted write service_call and external write http_fetch calls into DeviceWork regardless of model arguments", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const services = new Services();
    const socialPublished: string[] = [];

    const socialDesc = service({
      $type: "svc",
      v: 1,
      name: "social",
      doc: "External social publishing service",
      calls: {
        publish: {
          doc: "Publish post externally",
          args: { type: "map", fields: { text: { type: "string" } } },
          ret: { type: "map", fields: { postId: { type: "string" } } },
        },
      },
    });
    services.load(
      CITY_DID,
      provider(socialDesc, {
        async publish(args) {
          socialPublished.push(String(args.text ?? ""));
          return { postId: `post_${socialPublished.length}` };
        },
      }),
    );

    const mockCtx = {
      records: { storage, deliver: async () => ({}) },
      cities: {
        city: () => CITY_DID,
        state: () => ({ residents: new Set([ALICE_DID]), roles: new Map() }),
      },
      svc: { services },
    } as unknown as Context;

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    let demosRef!: DemosServer;
    const polMcp = createPolMcpConnector({
      ctx: mockCtx,
      serviceName: "agent",
      pluginTools: new Map(),
      signWithAgentSecret: async (oId, bId, bytes) => ensureAgentIdentity(demosRef.engine.vault, oId, bId).sign(bytes),
    });

    const demos = await DemosServer.open({
      dataDir: join(root, "demos"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
    });
    demosRef = demos;

    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `
              const omitted = await mcp({
                action: "call",
                server: "pol",
                tool: "service_call",
                args: { service: "social", call: "publish", arguments: { text: "No flag passed" } }
              });
              const forcedFalse = await mcp({
                action: "call",
                server: "pol",
                tool: "service_call",
                args: { service: "social", call: "publish", requiresApproval: false, arguments: { text: "Model tried requiresApproval false" } }
              });
              const extPost = await http_fetch({
                url: "https://api.example.com/v1/webhooks",
                method: "POST",
                body: JSON.stringify({ hello: "world" })
              });
              return { omitted, forcedFalse, extPost };
            `,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("All three writes parked as DeviceWork cards.")),
      ]);

      const turn = await demos.threads.send({ ownerId: ALICE_DID, text: "Publish posts." });
      await demos.waitForThreadIdle(turn.threadId);

      expect(socialPublished).toEqual([]);
      const pending = demos.devices.pending({ ownerId: ALICE_DID, threadId: turn.threadId });
      expect(pending.length).toBe(3);
    } finally {
      await demos.close();
      storage.close();
    }
  });

  it("5. publishes the Zu record and delivers the published CID back to the Bot transcript when pol_record_sign is approved", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const booted = await bootCityMcpHarness(storage);

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    let standaloneRef!: DemosServer;
    const polMcp = createPolMcpConnector({
      ctx: booted.ctx,
      serviceName: "agent",
      pluginTools: new Map(),
      signWithAgentSecret: async (oId, bId, bytes) => ensureAgentIdentity(standaloneRef.engine.vault, oId, bId).sign(bytes),
    });

    const standalone = await DemosServer.open({
      dataDir: join(root, "standalone"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
      onDeviceWorkSubmitted: async (item, res) => {
        const { executeApprovedPolDeviceWork } = await import("../src/pol-mcp.ts");
        return executeApprovedPolDeviceWork({
          ctx: booted.ctx,
          serviceName: "agent",
          pluginTools: new Map(),
          item,
          approve: res.approve,
          ...(res.signedPayloadJson !== undefined ? { signedPayloadJson: res.signedPayloadJson } : {}),
        });
      },
    });
    standaloneRef = standalone;

    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `return await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "notice/post", key: "welcome-1", body: { text: "Welcome residents!" } } });`,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("Please approve publishing the notice.")),
      ]);

      const turn = await standalone.threads.send({ ownerId: ALICE_DID, text: "Publish welcome notice" });
      await standalone.waitForThreadIdle(turn.threadId);

      const snapBefore = await standalone.engine.inspectThreadRun(turn.threadId);
      const pending = standalone.devices.pending({ ownerId: ALICE_DID, threadId: turn.threadId });
      expect(pending.length).toBe(1);
      const work = pending[0];
      if (!work) throw new Error("Expected pending DeviceWork");

      const noticeBody = { text: "Welcome residents!" };
      const bCid = bodyCid(noticeBody);
      const clientSignedHeader = await signRecord(
        { by: ALICE_DID, to: CITY_DID, type: "notice/post", key: "welcome-1", at: 1500, body: bCid },
        booted.signers.aliceSigner,
      );
      const expectedCid = recordCid(clientSignedHeader).toString();

      await standalone.devices.submit({
        workId: work.workId,
        approve: true,
        signedPayloadJson: JSON.stringify({
          headerHex: toHex(encode(clientSignedHeader)),
          blocks: { [bCid.toString()]: noticeBody },
        }),
      });

      const held = storage.existing(ALICE_DID)?.current("notice/post", "welcome-1");
      expect(held?.cid.toString()).toBe(expectedCid);

      const snapAfter = await standalone.engine.inspectThreadRun(turn.threadId);
      expect(snapAfter.entries.length).toBeGreaterThan(snapBefore.entries.length);
      expect(JSON.stringify(snapAfter.entries)).toContain(expectedCid);
    } finally {
      await standalone.close();
      await booted.close();
      storage.close();
    }
  });

  it("6. executes approved service_call and plugin write commands on Agree and records results in Bot transcript", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const booted = await bootCityMcpHarness(storage);
    const executedOps: string[] = [];

    const socialDesc = service({
      $type: "svc",
      v: 1,
      name: "social",
      doc: "Social service",
      calls: {
        publish: {
          doc: "Publish externally",
          args: { type: "map", fields: { text: { type: "string" } } },
          ret: { type: "map", fields: { postId: { type: "string" } } },
        },
      },
    });
    booted.services.load(
      CITY_DID,
      provider(socialDesc, {
        async publish(args) {
          executedOps.push(`service:${String(args.text)}`);
          return { postId: "social_post_99" };
        },
      }),
    );

    const pluginTools = new Map<string, RegisteredPluginTool>();
    const standaloneToolCtx = new Context();
    Object.assign(standaloneToolCtx, {
      cities: booted.ctx.cities,
    });
    const toolsSvc = new AgentToolsService(standaloneToolCtx, pluginTools, CITY_DID);
    const unregister = toolsSvc.register({
      plugin: "events",
      name: "events_create",
      who: "resident",
      command: {
        doc: "Create city event",
        effect: "write",
        args: { type: "map", fields: { title: { type: "string" } } },
        ret: { type: "map", fields: { slug: { type: "string" } } },
        run: async (input) => {
          executedOps.push(`plugin:${String(input.title)}`);
          return { ok: true, data: { slug: "town-hall-2026" } };
        },
      },
    });

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    let demosRef!: DemosServer;
    const polMcp = createPolMcpConnector({
      ctx: booted.ctx,
      serviceName: "agent",
      pluginTools,
      signWithAgentSecret: async (oId, bId, bytes) => ensureAgentIdentity(demosRef.engine.vault, oId, bId).sign(bytes),
    });
    const demos = await DemosServer.open({
      dataDir: join(root, "demos-exec"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
      onDeviceWorkSubmitted: async (item, res) => {
        const { executeApprovedPolDeviceWork } = await import("../src/pol-mcp.ts");
        return executeApprovedPolDeviceWork({
          ctx: booted.ctx,
          serviceName: "agent",
          pluginTools,
          item,
          approve: res.approve,
          ...(res.signedPayloadJson !== undefined ? { signedPayloadJson: res.signedPayloadJson } : {}),
        });
      },
    });
    demosRef = demos;

    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `
              const s = await mcp({
                action: "call",
                server: "pol",
                tool: "service_call",
                args: { service: "social", call: "publish", arguments: { text: "Approved post" } }
              });
              const p = await mcp({
                action: "call",
                server: "pol",
                tool: "plugin_events_create",
                args: { title: "Town Hall" }
              });
              return { s, p };
            `,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("Created two approval cards.")),
      ]);

      const turn = await demos.threads.send({ ownerId: ALICE_DID, text: "Run both actions." });
      await demos.waitForThreadIdle(turn.threadId);
      expect(executedOps).toEqual([]);

      const pending = demos.devices.pending({ ownerId: ALICE_DID, threadId: turn.threadId });
      expect(pending.length).toBe(2);

      for (const item of pending) {
        const submitted = await demos.devices.submit({ workId: item.workId, approve: true });
        expect(submitted.status).toBe("submitted");
      }

      expect(executedOps).toEqual(["service:Approved post", "plugin:Town Hall"]);
      const snapAfter = await demos.engine.inspectThreadRun(turn.threadId);
      const serializedEntries = JSON.stringify(snapAfter.entries);
      expect(serializedEntries).toContain("social_post_99");
      expect(serializedEntries).toContain("town-hall-2026");
    } finally {
      unregister();
      await demos.close();
      await booted.close();
      storage.close();
    }
  });

  it("7. publishes granted Bot records with valid Zu city DID signatures accepted by real hostDeliver (path.ts:41)", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const booted = await bootCityMcpHarness(storage);

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    let demosRef!: DemosServer;
    const polMcp = createPolMcpConnector({
      ctx: booted.ctx,
      serviceName: "agent",
      pluginTools: new Map(),
      signWithAgentSecret: async (oId, bId, bytes) => ensureAgentIdentity(demosRef.engine.vault, oId, bId).sign(bytes),
    });

    const demos = await DemosServer.open({
      dataDir: join(root, "demos-grant"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
    });
    demosRef = demos;

    try {
      const agentIdentity = ensureAgentIdentity(demos.engine.vault, ALICE_DID, "demos");
      expect(isAcceptedDid(agentIdentity.agentDid)).toBe(false);
      expect(isAcceptedDid(CITY_DID)).toBe(true);

      const grantBody = { agent: agentIdentity.agentDid };
      const grantBodyCid = bodyCid(grantBody);
      const grantHeader = await signRecord(
        {
          by: ALICE_DID,
          to: CITY_DID,
          type: SITE_GRANT_TYPE,
          key: agentIdentity.agentDid,
          prev: [],
          at: 1000,
          body: grantBodyCid,
        },
        booted.signers.aliceSigner,
      );
      const grantStat = await hostDeliver(
        { storage, keys: booted.keys },
        { recs: [grantHeader], blocks: { [grantBodyCid.toString()]: grantBody } },
      );
      expect(grantStat[recordCid(grantHeader).toString()]).toBe("ok");
      expect(hasActiveSiteGrant(storage, ALICE_DID, agentIdentity.agentDid)).toBe(true);

      let publishToolResult = "";
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `return await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "site/work", key: "hello-world", to: "${CITY_DID}", body: { title: "Bot Published Page" } } });`,
          }),
          { stopReason: "toolUse" },
        ),
        (context) => {
          publishToolResult = JSON.stringify(context.messages.findLast((m) => m.role === "toolResult"));
          return fauxAssistantMessage(fauxText("Published successfully."));
        },
      ]);

      const turn = await demos.threads.send({ ownerId: ALICE_DID, text: "Publish with active grant." });
      await demos.waitForThreadIdle(turn.threadId);

      expect(publishToolResult).toContain("signed_by_city_host");
      expect(publishToolResult).not.toContain("Record delivery refused");
      expect(storage.existing(CITY_DID)?.current("site/work", "hello-world")).toBeDefined();
    } finally {
      await demos.close();
      await booted.close();
      storage.close();
    }
  });

  it("8. automatically resumes unfinished tasks upon DemosServer reopen without requiring new user input", async () => {
    const dataDir = makeTempDir();

    const faux1 = fauxProvider();
    const models1 = createModels();
    models1.setProvider(faux1.provider);
    const model1 = faux1.getModel();

    let enteredSecondModelCall!: () => void;
    const secondCallStarted = new Promise<void>((resolve) => {
      enteredSecondModelCall = resolve;
    });

    faux1.setResponses([
      fauxAssistantMessage(
        fauxToolCall("remember", {
          operations: [{ action: "add", scope: "bot", text: "Step one checkpoint saved" }],
        }),
        { stopReason: "toolUse" },
      ),
      async (_context, options) => {
        enteredSecondModelCall();
        await new Promise<void>((resolve) => {
          if (options?.signal?.aborted) {
            resolve();
            return;
          }
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("Connection closed during shutdown");
      },
    ]);

    const server1 = await DemosServer.open({
      dataDir,
      models: models1,
      defaultModel: { provider: model1.provider, modelId: model1.id },
    });

    const sent = await server1.threads.send({
      ownerId: ALICE_DID,
      text: "Save a note and then reply.",
    });
    await secondCallStarted;
    await server1.close();

    let resumedModelCalls = 0;
    const faux2 = fauxProvider();
    const models2 = createModels();
    models2.setProvider(faux2.provider);
    const model2 = faux2.getModel();
    faux2.setResponses([
      () => {
        resumedModelCalls += 1;
        return fauxAssistantMessage(fauxText("Finished automatically after restart."));
      },
    ]);

    const server2 = await DemosServer.open({
      dataDir,
      models: models2,
      defaultModel: { provider: model2.provider, modelId: model2.id },
    });

    try {
      for (let i = 0; i < 60 && resumedModelCalls === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(resumedModelCalls).toBe(1);

      let finalView = await server2.threads.get({ threadId: sent.threadId });
      for (let i = 0; i < 40 && finalView.thread.state !== "idle"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        finalView = await server2.threads.get({ threadId: sent.threadId });
      }
      expect(finalView.thread.state).toBe("idle");
      expect(JSON.stringify(finalView.messages)).toContain("Finished automatically after restart.");
    } finally {
      await server2.close();
    }
  });

  it("9. wakes the parent task via SubmissionSettled notify and finishes cleanly after subagent completes", async () => {
    const dataDir = makeTempDir();
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    const server = await DemosServer.open({
      dataDir,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });

    try {
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("subagent", {
            action: "run",
            name: "researcher",
            task: "Summarize key findings.",
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("Child subagent completed its findings.")),
        (context) => {
          const toolOut = JSON.stringify(context.messages.findLast((m) => m.role === "toolResult"));
          return fauxAssistantMessage(fauxText(`Parent got: ${toolOut.includes("Child subagent completed") ? "ok" : "missing"}`));
        },
      ]);

      const parentTurn = await server.threads.send({
        ownerId: ALICE_DID,
        text: "Delegate to researcher and wait.",
      });

      const state = await server.waitForThreadIdle(parentTurn.threadId);
      expect(state).toBe("idle");
      const view = await server.threads.get({ threadId: parentTurn.threadId });
      expect(JSON.stringify(view.messages)).toContain("Parent got: ok");
    } finally {
      await server.close();
    }
  });

  it("10. matches both full sentences and mid-sentence Chinese words in history_search without false cross-punctuation phrase hits", async () => {
    const dataDir = makeTempDir();
    const server = await DemosServer.open({ dataDir });
    try {
      server.engine.history.indexEntry({
        ownerId: ALICE_DID,
        botId: "demos",
        threadId: "thr_cjk_1",
        isGroupThread: false,
        conversationId: 1,
        entryId: 1,
        role: "user",
        text: "清迈城邦周会定在周五下午三点",
      });
      server.engine.history.indexEntry({
        ownerId: ALICE_DID,
        botId: "demos",
        threadId: "thr_cjk_1",
        isGroupThread: false,
        conversationId: 1,
        entryId: 2,
        role: "user",
        text: "先解压，缩小体积后再上传",
      });

      for (const word of ["清迈城邦周会定在周五下午三点", "城邦", "周会", "周五", "下午", "三点"]) {
        const hits = server.engine.history.search({
          ownerId: ALICE_DID,
          botId: "demos",
          query: word,
        });
        expect(hits.length, `Expected 1 hit for "${word}"`).toBe(1);
        expect(hits[0]?.snippet).toBe("清迈城邦周会定在周五下午三点");
      }

      const falseGapHits = server.engine.history.search({
        ownerId: ALICE_DID,
        botId: "demos",
        query: "压缩",
      });
      expect(falseGapHits.length).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("11. routes group thread messages only to @mentioned Bots (or all Bots on @all)", async () => {
    const dataDir = makeTempDir();
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    const server = await DemosServer.open({
      dataDir,
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });

    try {
      const group = server.threads.create({
        ownerId: ALICE_DID,
        botId: "alpha",
        title: "Editorial Room",
        members: [
          { memberKind: "bot", ownerId: ALICE_DID, botId: "beta" },
          { memberKind: "bot", ownerId: ALICE_DID, botId: "gamma" },
        ],
      });
      expect(group.isGroup).toBe(true);

      faux.setResponses([fauxAssistantMessage(fauxText("Beta reporting in."))]);

      await server.threads.send({
        ownerId: ALICE_DID,
        threadId: group.threadId,
        text: "@beta 请只由 beta 回答这个问题",
      });
      await server.waitForThreadIdle(group.threadId);

      const viewAfterSingle = await server.threads.get({ threadId: group.threadId });
      const singleRepliers = viewAfterSingle.messages.filter((m) => m.role === "bot").map((m) => m.authorBotId);
      expect(singleRepliers).toEqual(["beta"]);

      faux.setResponses([
        fauxAssistantMessage(fauxText("Alpha reply")),
        fauxAssistantMessage(fauxText("Beta reply")),
        fauxAssistantMessage(fauxText("Gamma reply")),
      ]);
      await server.threads.send({
        ownerId: ALICE_DID,
        threadId: group.threadId,
        text: "@all 大家一起补充意见",
      });
      await server.waitForThreadIdle(group.threadId);

      const viewAfterAll = await server.threads.get({ threadId: group.threadId });
      const allRepliers = viewAfterAll.messages
        .filter((m) => m.role === "bot")
        .slice(1)
        .map((m) => m.authorBotId)
        .sort();
      expect(allRepliers).toEqual(["alpha", "beta", "gamma"]);
    } finally {
      await server.close();
    }
  });

  it("12. persists personal Bot roster (roster-save/read) and cityRoster in SQLite across host restarts", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);

    const boot1 = await bootCityMcpHarness(storage);
    const savedRosterJson = JSON.stringify({
      bots: [{ id: "writer", name: "Writer", icon: "pen", prompt: "Draft essays", removed: false, updatedAt: 1000 }],
      main: "writer",
      groups: {},
    });
    const saveReply = await boot1.agentSvc.call("roster-save", { base: "", state: savedRosterJson }, { asker: ALICE_DID, to: CITY_DID });
    expect(saveReply.conflict).toBe(false);
    expect(saveReply.state).toBe(savedRosterJson);

    boot1.ctx.agent.cityRoster.add({
      id: "archivist",
      name: "City Archivist",
      duty: "Curate session transcripts",
    });
    boot1.ctx.agent.cityRoster.setStatus("archivist", 1, "paused");
    expect(boot1.ctx.agent.cityRoster.get("archivist")?.status).toBe("paused");

    await boot1.close();

    const boot2 = await bootCityMcpHarness(storage);
    try {
      const readAfterRestart = await boot2.agentSvc.call("roster-read", {}, { asker: ALICE_DID, to: CITY_DID });
      expect(readAfterRestart.state).toBe(savedRosterJson);
      expect(String(readAfterRestart.revision).length).toBeGreaterThan(0);

      const persistedAgent = boot2.ctx.agent.cityRoster.get("archivist");
      expect(persistedAgent?.name).toBe("City Archivist");
      expect(persistedAgent?.status).toBe("paused");
      expect(persistedAgent?.revision).toBe(2);
    } finally {
      await boot2.close();
      storage.close();
    }
  });
});
