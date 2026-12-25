import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Storage as HostStorage, madeBlobs, openBlob } from "@pol/host";
import { DemosServer, ensureAgentIdentity } from "@pol/srv-demos";
import { bodyCid, type Cid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it } from "vitest";
import { compileThreadDeliverables } from "../src/deliverables.ts";
import { AgentToolsService } from "../src/index.ts";
import { createPolMcpConnector, hasActiveSiteGrant, type RegisteredPluginTool, SITE_GRANT_TYPE, SITE_REVOKE_TYPE } from "../src/pol-mcp.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "svc-city-mcp-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("@pol/svc-city-mcp Pol MCP server & application adapter", () => {
  it("serves Pol records over standard JSON-RPC MCP with <<< >>> fence and signs offline with agentDid once site/grant is active", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const cityDid = "did:zu:testcity2222222222222222";
    const ownerDid = "did:zu:ownerzzz2222222222222222";
    const ownerSigner = secretKeySigner(randomSecretKey());

    const evBody = { title: "ZuChiangMai Architecture Day", location: "Main Hall" };
    const evBodyCid = bodyCid(evBody);
    const evHeader = await signRecord(
      { by: ownerDid, to: cityDid, type: "ev/event", key: "arch-day", prev: [], at: 1000, body: evBodyCid },
      ownerSigner,
    );
    const ownerStore = storage.person(ownerDid);
    ownerStore.putBody(evBodyCid, encode(evBody));
    ownerStore.put(recordCid(evHeader), encode(evHeader), evHeader);

    const deliveredCids: string[] = [];
    const mockCtx = {
      records: {
        storage,
        deliver: async ({ recs, blocks }: { recs: readonly (typeof evHeader)[]; blocks: Record<string, unknown> }) => {
          const out: Record<string, string> = {};
          for (const h of recs) {
            const c = recordCid(h);
            const pStore = storage.person(h.by);
            if (h.body) {
              const blk = blocks[h.body.toString()];
              if (blk) pStore.putBody(h.body, encode(blk as never));
            }
            pStore.put(c, encode(h), h);
            out[c.toString()] = "ok";
            deliveredCids.push(c.toString());
          }
          return out;
        },
      },
      cities: {
        city: () => cityDid,
        state: () => ({ residents: new Set([ownerDid]), roles: new Map([[ownerDid, new Set(["coordinator"])]]) }),
      },
      svc: {
        services: {
          of: () => [],
          get: () => undefined,
        },
      },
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
              const events = await mcp({ action: "call", server: "pol", tool: "records_query", args: { type: "ev/event", to: "${cityDid}" } });
              const pub1 = await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "site/work", key: "hello-garden", to: "${cityDid}", body: { title: "Hello Garden" } } });
              return { fenced: events.fenced, pubStatus: pub1.status };
            `,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("Queried events and parked ungranted site/work as DeviceWork.")),
      ]);

      const turn1 = await demos.threads.send({
        ownerId: ownerDid,
        text: "Read events and publish a Garden page.",
      });
      await demos.waitForThreadIdle(turn1.threadId);

      const pending = demos.devices.pending({ ownerId: ownerDid, threadId: turn1.threadId });
      expect(pending.length).toBe(1);
      expect(deliveredCids.length).toBe(0);

      const agentIdentity = ensureAgentIdentity(demos.engine.vault, ownerDid, "demos");
      const grantBody = { agent: agentIdentity.agentDid };
      const grantBodyCid = bodyCid(grantBody);
      const grantHeader = await signRecord(
        { by: ownerDid, to: cityDid, type: SITE_GRANT_TYPE, key: agentIdentity.agentDid, prev: [], at: 2000, body: grantBodyCid },
        ownerSigner,
      );
      ownerStore.putBody(grantBodyCid, encode(grantBody));
      ownerStore.put(recordCid(grantHeader), encode(grantHeader), grantHeader);
      expect(hasActiveSiteGrant(storage, ownerDid, agentIdentity.agentDid)).toBe(true);

      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `return await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "site/work", key: "hello-garden", to: "${cityDid}", body: { title: "Authorized Garden Work" } } });`,
          }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage(fauxText("Signed offline with agentDid and published.")),
      ]);

      await demos.threads.send({
        ownerId: ownerDid,
        threadId: turn1.threadId,
        text: "Publish now with active site/grant.",
      });
      await demos.waitForThreadIdle(turn1.threadId);
      expect(deliveredCids.length).toBe(1);

      const revokeBody = { agent: agentIdentity.agentDid };
      const revokeBodyCid = bodyCid(revokeBody);
      const revokeHeader = await signRecord(
        { by: ownerDid, to: cityDid, type: SITE_REVOKE_TYPE, key: agentIdentity.agentDid, prev: [], at: 3000, body: revokeBodyCid },
        ownerSigner,
      );
      ownerStore.putBody(revokeBodyCid, encode(revokeBody));
      ownerStore.put(recordCid(revokeHeader), encode(revokeHeader), revokeHeader);
      expect(hasActiveSiteGrant(storage, ownerDid, agentIdentity.agentDid)).toBe(false);
    } finally {
      await demos.close();
      storage.close();
    }
  });

  it("supports Pol command.run plugin tool registration without spec.execute errors and reads Zu blobs via blobs_read", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const cityDid = "did:zu:testcity2222222222222222";
    const ownerDid = "did:zu:ownerzzz2222222222222222";

    const blobs = madeBlobs(storage, "test-marks");
    const transcriptCid = blobs.put(utf8("Speaker 1: Welcome to ZuChiangMai Recap Day!"), 1000);

    const pluginTools = new Map<string, RegisteredPluginTool>();
    const mockCtx = new Context();
    Object.assign(mockCtx, {
      records: {
        storage,
        openBlob: (c: Cid) => openBlob(storage.root, c),
        deliver: async () => ({}),
      },
      cities: {
        city: () => cityDid,
        state: () => ({ residents: new Set([ownerDid]), roles: new Map([[ownerDid, new Set(["coordinator"])]]) }),
      },
      svc: {
        services: {
          of: () => [],
          get: () => undefined,
        },
      },
    });

    const toolsSvc = new AgentToolsService(mockCtx, pluginTools, cityDid);
    const unregister = toolsSvc.register({
      plugin: "venue",
      name: "venue_events",
      who: "resident",
      capability: "records",
      publicRead: true,
      command: {
        doc: "List venue events ready for recap.",
        effect: "read",
        args: { type: "map", fields: { limit: { type: "integer" } } },
        ret: { type: "map", req: ["count"], fields: { count: { type: "integer" } } },
        run: async (input) => ({
          ok: true,
          data: { count: typeof input.limit === "number" ? input.limit : 2 },
        }),
      },
    });

    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    let demosRef!: DemosServer;
    const polMcp = createPolMcpConnector({
      ctx: mockCtx,
      serviceName: "agent",
      pluginTools,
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
      let observedRes: unknown;
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `
              const venueRes = await mcp({ action: "call", server: "pol", tool: "plugin_venue_events", args: { limit: 3 } });
              const blobRes = await mcp({ action: "call", server: "pol", tool: "blobs_read", args: { cid: "${transcriptCid.toString()}" } });
              return { venueText: venueRes.text, blobText: blobRes.text };
            `,
          }),
          { stopReason: "toolUse" },
        ),
        (context) => {
          observedRes = context.messages.findLast((m) => m.role === "toolResult");
          return fauxAssistantMessage(fauxText("Read venue events and transcript blob."));
        },
      ]);

      const turn = await demos.threads.send({
        ownerId: ownerDid,
        text: "Check recap materials.",
      });
      await demos.waitForThreadIdle(turn.threadId);
      const serialized = JSON.stringify(observedRes);
      expect(serialized).toMatch(/count[^0-9]*3/);
      expect(serialized).toContain("Welcome to ZuChiangMai Recap Day!");
    } finally {
      unregister();
      await demos.close();
      storage.close();
    }
  });

  it("compiles YAML-frontmatter Recap Markdown into clean post_article deliverables with promoted slide image blobs, stripped raw frontmatter/materials dumps, and deduplicated versions", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const blobs = madeBlobs(storage, "demos-blobs");
    const demos = await DemosServer.open({ dataDir: join(root, "demos") });

    try {
      const ownerDid = "did:zu:owner1000000000000000000";
      const thread = demos.threads.create({ ownerId: ownerDid, botId: "demos", isHome: true });
      const ws = demos.engine.vmPool.botWorkspaceDir(ownerDid, "demos");

      const { mkdirSync, writeFileSync } = await import("node:fs");
      mkdirSync(join(ws, "work", "deck"), { recursive: true });
      const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
      writeFileSync(join(ws, "work", "deck", "slide-03.png"), pngBytes);

      demos.engine.artifactsAndQuestions.saveArtifact({
        ownerId: ownerDid,
        threadId: thread.threadId,
        botId: "demos",
        name: "events.md",
        artifactKind: "document",
        mime: "text/markdown",
        description: "Old events v1",
        bytes: utf8("# Recent Events\n\n- Old item"),
      });
      demos.engine.artifactsAndQuestions.saveArtifact({
        ownerId: ownerDid,
        threadId: thread.threadId,
        botId: "demos",
        name: "events.md",
        artifactKind: "document",
        mime: "text/markdown",
        description: "Fresh events v2",
        bytes: utf8("# Recent ZuChiangMai Events\n\n- Body Composition Workshop"),
      });

      const recapMd = `---
workKind: recap
title: "What Your Weight Is Made Of: Body Composition Through the Holidays"
subtitle: "Tristan Maruyama on reading InBody, Seca and DEXA results"
lead: "Two people can step on the same scale and carry very different health risks."
event: "did:zu:qhg2xyodgman7majdi4moqzt~sola-3n4xhuquu2roi"
lang: en
speakers:
  - name: "Tristan Maruyama"
    roleName: "Speaker"
---

# What Your Weight Is Made Of: Body Composition Through the Holidays

Two people can step on the same scale and carry very different health risks. Muscle and fat play different roles in long-term health.

![Visceral vs subcutaneous fat distribution across DEXA scans](work/deck/slide-03.png)

## Fat is not one tissue

Visceral fat around abdominal organs carries the strongest metabolic signal.

---

**Materials:** venue recording 73:36 (\`tape/take\` 0d62f0a271545283fd8bd83198e4c3a9); transcript (\`arc/tr\` 54ea22f3e2fdb92a2100eb529c4d9b84-en).
`;

      demos.engine.artifactsAndQuestions.saveArtifact({
        ownerId: ownerDid,
        threadId: thread.threadId,
        botId: "demos",
        name: "body-composition-recap.md",
        artifactKind: "markdown",
        mime: "text/markdown",
        description: "Recap v1 — Body Composition",
        bytes: utf8(recapMd),
      });

      const artifacts = demos.artifacts.list({ ownerId: ownerDid, threadId: thread.threadId });
      expect(artifacts.length).toBe(3);

      const compiled = compileThreadDeliverables({
        artifacts,
        readBytes: (id) => demos.engine.artifactsAndQuestions.readArtifactBytes(id)?.bytes,
        workspaceDir: ws,
        blobsStore: blobs,
        hostBlobSize: () => undefined,
      });

      expect(compiled.deliverables.length).toBe(2);
      const recapDeliv = compiled.deliverables.find((d) => d.kind === "post_article");
      expect(recapDeliv).toBeDefined();
      expect(recapDeliv?.title).toBe("What Your Weight Is Made Of: Body Composition Through the Holidays");
      expect(recapDeliv?.title).not.toContain(".md");
      expect(recapDeliv?.blobs?.length).toBe(1);
      expect(recapDeliv?.blobs?.[0]?.mime).toBe("image/png");

      const parsedBody = JSON.parse(recapDeliv?.body ?? "{}") as {
        workKind?: string;
        lead?: string;
        speakers?: string[];
        blocks?: { kind: string; text?: string; slide?: number; cid?: string }[];
      };
      expect(parsedBody.workKind).toBe("recap");
      expect(parsedBody.speakers).toEqual(["Tristan Maruyama"]);
      expect(parsedBody.lead).toBe("Tristan Maruyama on reading InBody, Seca and DEXA results");
      expect(JSON.stringify(parsedBody.blocks)).not.toContain("workKind: recap");
      expect(JSON.stringify(parsedBody.blocks)).not.toContain("tape/take");
      expect(parsedBody.blocks?.some((b) => b.kind === "image" && b.slide === 3 && Boolean(b.cid))).toBe(true);

      const reportDeliv = compiled.deliverables.find((d) => d.kind === "report");
      expect(reportDeliv?.title).toBe("Recent ZuChiangMai Events");
    } finally {
      await demos.close();
      storage.close();
    }
  });

  it("settles unanswered model failures to failed state with runFailure detail instead of silently returning idle", async () => {
    const root = makeTempDir();
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    const demos = await DemosServer.open({
      dataDir: join(root, "demos"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    });

    try {
      faux.setResponses([
        fauxAssistantMessage([], {
          stopReason: "error",
          errorMessage: "Upstream provider returned 400 invalid request",
        }),
      ]);

      const turn = await demos.threads.send({
        ownerId: "did:zu:owner1000000000000000000",
        text: "Trigger upstream failure.",
      });
      const finalState = await demos.waitForThreadIdle(turn.threadId);
      expect(finalState).toBe("failed");

      const threadView = await demos.threads.get({ threadId: turn.threadId, limit: 10 });
      expect(threadView.thread.state).toBe("failed");

      const runSnap = await demos.engine.inspectThreadRun(turn.threadId, 10);
      expect(runSnap.runFailure).toBeDefined();
      expect(runSnap.runFailure?.reason).toBe("model_error");
      expect(runSnap.runFailure?.detail).toContain("Upstream provider returned 400");
    } finally {
      await demos.close();
    }
  });
});
