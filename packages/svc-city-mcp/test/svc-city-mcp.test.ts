import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Storage as HostStorage, madeBlobs, openBlob } from "@pol/host";
import { DemosServer } from "@pol/srv-demos";
import { type Cid, utf8 } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, describe, expect, it } from "vitest";
import { compileThreadDeliverables } from "../src/deliverables.ts";
import { AgentToolsService } from "../src/index.ts";
import { createPolMcpConnector, type RegisteredPluginTool } from "../src/pol-mcp.ts";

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
  it("keeps portable skill instructions aligned with the Pol connector and Canvas", async () => {
    const pol = createPolMcpConnector({ ctx: new Context(), serviceName: "demos", pluginTools: new Map() });
    const demos = await DemosServer.open({ dataDir: makeTempDir(), mcpServers: [pol] });
    try {
      const tools = await demos.engine.toolGate.listTools("pol");
      const names = tools.map((t) => t.name);
      expect(pol.description).toMatch(/arc\/article.*arc\/item.*post\/\*.*Canvas.*background routine.*cap\/grant/);
      expect(tools.find((t) => t.name === "records_publish")?.description).toMatch(/attach_artifact.*Canvas/);
      const skills = demos.skills.list({ ownerId: "alice", botId: "demos" });
      expect(skills.length).toBeGreaterThanOrEqual(13);
      for (const { slug, markdown } of skills) {
        expect(markdown, slug).not.toMatch(/(^|[^`])``([^`]|$)/m);
        expect(markdown, slug).not.toMatch(/\b(?:activate_skill|pol_\w+)\b|mcp\(\s*["']|server:\s*["']city["']/);
        expect(markdown, slug).not.toMatch(/service:\s*["'](?:agent|demos|social)["']|call:\s*["'](?:illustrate|transcribe)["']/);
        for (const [, name] of markdown.matchAll(/(?:`pol\/|tool:\s*["'])(\w+)/g)) expect(names, slug).toContain(name);
      }
      for (const slug of [
        "writing",
        "press",
        "event-recap",
        "archive-curator",
        "careful-translation",
        "post-distribution",
        "post-and-zupost",
      ]) {
        const guide = skills.find((s) => s.slug === slug)?.markdown;
        expect(guide, slug).toMatch(/never call `pol\/records_publish`.*interactive.*arc\/article/i);
        expect(guide, slug).toContain("attach_artifact");
        expect(guide, slug).toContain("Canvas");
      }
    } finally {
      await demos.close();
    }
  });

  it("supports Pol command.run plugin tool registration without spec.execute errors and reads Zu blobs via blobs_read", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const cityDid = "did:zu:testcity0000000000000000";
    const ownerDid = "did:zu:owner1000000000000000000";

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

    const polMcp = createPolMcpConnector({
      ctx: mockCtx,
      serviceName: "demos",
      pluginTools,
    });

    const demos = await DemosServer.open({
      dataDir: join(root, "demos"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
    });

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
subtitle: "Alice on reading InBody, Seca and DEXA results"
lead: "Two people can step on the same scale and carry very different health risks."
event: "did:zu:qhg2xyodgman7majdi4moqzt~sola-3n4xhuquu2roi"
lang: en
speakers:
  - name: "Alice"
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
      expect(parsedBody.speakers).toEqual(["Alice"]);
      expect(parsedBody.lead).toBe("Alice on reading InBody, Seca and DEXA results");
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

  it("routes interactive content drafts to Canvas instead of chat signing cards, supports blobs_put, hides internal UI services, and expires stale approvals on new turns", async () => {
    const root = makeTempDir();
    const storage = new HostStorage(root);
    const blobs = madeBlobs(storage, "demos-blobs");
    const cityDid = "did:zu:testcity2222222222222222";
    const ownerDid = "did:zu:ownerzzz2222222222222222";

    const { provider } = await import("@pol/svc-kit");
    const { service } = await import("@pol/zu");
    const venueDesc = service({
      $type: "svc",
      v: 1,
      name: "venue",
      doc: "Venue booking service",
      calls: {
        book: {
          doc: "Book a room",
          args: { type: "map", req: ["room"], fields: { room: { type: "string" } } },
          ret: { type: "map", fields: { bookingId: { type: "string" } } },
        },
      },
    });
    const venueProvider = provider(venueDesc, {
      async book(args) {
        return { bookingId: `bk_${String(args.room)}` };
      },
    });
    const internalDemosDesc = service({
      $type: "svc",
      v: 1,
      name: "demos",
      calls: {
        list: { args: { type: "map" }, ret: { type: "map" } },
      },
    });
    const internalDemosProvider = provider(internalDemosDesc, {
      async list() {
        return {};
      },
    });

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
          of: () => [venueProvider, internalDemosProvider],
          get: (_city: string, name: string) => (name === "venue" ? venueProvider : name === "demos" ? internalDemosProvider : undefined),
        },
      },
    });

    let demosRef!: DemosServer;
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    const fauxModel = faux.getModel();

    const polMcp = createPolMcpConnector({
      ctx: mockCtx,
      serviceName: "demos",
      pluginTools,
      blobsStore: blobs,
      readFile: ({ ownerId, botId }, relPath) => demosRef.engine.vmPool.readWorkspaceFile({ ownerId, botId }, relPath),
    });

    const demos = await DemosServer.open({
      dataDir: join(root, "demos"),
      models,
      defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
      mcpServers: [polMcp],
    });
    demosRef = demos;

    try {
      const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      demos.engine.vmPool.writeWorkspaceFile({ ownerId: ownerDid, botId: "demos" }, "work/deck/slide-01.png", pngBytes);

      let turn1Output = "";
      faux.setResponses([
        fauxAssistantMessage(
          fauxToolCall("codemode", {
            code: `
              const svcs = await mcp({ action: "call", server: "pol", tool: "services_list", args: {} });
              const blocked = await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "demos", call: "list", arguments: {} } });
              const put = await mcp({ action: "call", server: "pol", tool: "blobs_put", args: { workspacePath: "work/deck/slide-01.png" } });
              const draft = await mcp({ action: "call", server: "pol", tool: "records_publish", args: { type: "arc/article", key: "draft1", body: { title: "Draft" } } });
              const badVenue = await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "venue", call: "book", arguments: {} } });
              const goodVenue = await mcp({ action: "call", server: "pol", tool: "service_call", args: { service: "venue", call: "book", arguments: { room: "Main Hall" } } });
              return { svcs: svcs.text, blocked: blocked.error, put: put.text, draft: draft.error || draft.text, badVenue: badVenue.error, goodVenue };
            `,
          }),
          { stopReason: "toolUse" },
        ),
        (context) => {
          turn1Output = JSON.stringify(context.messages.findLast((m) => m.role === "toolResult"));
          return fauxAssistantMessage(fauxText("Waiting on room booking approval."));
        },
        fauxAssistantMessage(fauxText("Proceeding without booking.")),
      ]);

      const turn1 = await demos.threads.send({ ownerId: ownerDid, text: "Test Canvas routing and action cards." });
      await demos.waitForThreadIdle(turn1.threadId);

      expect(turn1Output).not.toContain('\\"name\\": \\"demos\\"');
      expect(turn1Output).toContain("internal UI bridge");
      expect(turn1Output).toContain("image/png");
      expect(turn1Output).toContain("deliver_via_canvas");
      expect(turn1Output).toContain("room is missing");

      const pendingAfterTurn1 = demos.devices.pending({ ownerId: ownerDid, threadId: turn1.threadId });
      expect(pendingAfterTurn1).toHaveLength(1);
      expect(pendingAfterTurn1[0]?.summary).toContain("venue/book");

      await new Promise((resolve) => setTimeout(resolve, 5));
      await demos.threads.send({ ownerId: ownerDid, threadId: turn1.threadId, text: "Never mind, skip booking." });
      await demos.waitForThreadIdle(turn1.threadId);
      const lastUser = (await demos.threads.get({ threadId: turn1.threadId })).messages.findLast((m) => m.role === "user");
      expect((lastUser?.createdAt ?? 0) > (pendingAfterTurn1[0]?.createdAt ?? 0)).toBe(true);

      await demos.threads.stop({ threadId: turn1.threadId });
      expect(demos.devices.pending({ ownerId: ownerDid, threadId: turn1.threadId })).toHaveLength(0);
    } finally {
      await demos.close();
      storage.close();
    }
  });
});
