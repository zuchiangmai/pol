import { describe, expect, it } from "vitest";
import { DEVICE_WORK_TTL_MS } from "../src/index.ts";
import { dbFor } from "./connection-fixture.ts";
import { fakeConnector, obey, openServer, shownTexts, tell, until } from "./support.ts";

const PUBLISH = { code: `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { title: "Draft" } });` };
const publishDay = (day: string) => ({
  code: `return await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: ${JSON.stringify(day)}, title: "Notice" } });`,
});

describe("ToolGate 7-day expiry and sign_failed handling", () => {
  it("expires stale pending device works after 7 days as expired rather than declined", async () => {
    let clock = 1_700_000_000_000;
    const server = await openServer(obey, {
      now: () => clock,
      mcpServers: [fakeConnector(() => ({ published: true }))],
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    expect(await tell(server, "alice", threadId, "codemode", PUBLISH)).toContain("pending_device_work");
    const [pending] = server.devices.pending({ ownerId: "alice", threadId });
    expect(pending?.status).toBe("pending");
    if (!pending) throw new Error("Expected pending work");

    clock += DEVICE_WORK_TTL_MS + 1_000;
    await expect(server.devices.submit({ workId: pending.workId, approve: true })).rejects.toThrow("expired after 7 days");
    const updated = server.engine.toolGate.getDeviceWork(pending.workId);
    expect(updated?.status).toBe("expired");
    expect(server.devices.pending({ ownerId: "alice", threadId })).toEqual([]);

    const { messages } = await server.threads.get({ threadId });
    const card = messages.flatMap((m) => m.blocks).find((b) => b.kind === "device_work" && b.workId === pending.workId);
    expect(card).toMatchObject({ kind: "device_work", workId: pending.workId, status: "expired" });
  });

  it("converges stale pending device works during startup recovery and rejects subsequent decline", async () => {
    let clock = 1_700_000_000_000;
    const server = await openServer(obey, {
      now: () => clock,
      mcpServers: [fakeConnector(() => ({ published: true }))],
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await tell(server, "alice", threadId, "codemode", PUBLISH);
    const [pending] = server.devices.pending({ ownerId: "alice", threadId });
    if (!pending) throw new Error("Expected pending work");

    clock += DEVICE_WORK_TTL_MS + 5_000;
    const expired = await server.engine.expireStaleWork(threadId);
    expect(expired.expiredDeviceWorks).toBe(1);
    expect(server.engine.toolGate.getDeviceWork(pending.workId)?.status).toBe("expired");
    await expect(server.devices.submit({ workId: pending.workId, approve: false })).rejects.toThrow("expired");
  });

  it("records sign_failed on card block and wakes the Bot with the device signing error reason", async () => {
    const asks = fakeConnector(
      () => ({ requiresDeviceWork: { summary: "Sign article", payload: { title: "Hello" }, signature: true } }),
      {},
    );
    const server = await openServer(obey, { mcpServers: [asks] });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    await tell(server, "alice", threadId, "codemode", PUBLISH);
    const [pending] = server.devices.pending({ ownerId: "alice", threadId });
    if (!pending) throw new Error("Expected pending signature card");

    const settled = await server.engine.toolGate.submitDeviceWork({
      workId: pending.workId,
      outcome: "sign_failed",
      errorReason: "Passkey prompt dismissed by user",
    });
    expect(settled.status).toBe("sign_failed");
    expect(settled.errorReason).toBe("Passkey prompt dismissed by user");

    const { messages } = await server.threads.get({ threadId });
    const card = messages.flatMap((m) => m.blocks).find((b) => b.kind === "device_work" && b.workId === pending.workId);
    expect(card).toMatchObject({
      kind: "device_work",
      workId: pending.workId,
      status: "sign_failed",
      errorReason: "Passkey prompt dismissed by user",
    });

    const heard = await until("sign_failed report", async () =>
      (await shownTexts(server, threadId)).find((text) => text.startsWith("Heard:")),
    );
    expect(heard).toContain("signing failed");
    expect(heard).toContain("Passkey prompt dismissed by user");
  });
});

describe("ToolGate synchronous in-transaction decline, matching, and race ordering", () => {
  it("declines only the targeted pending workId inside a transaction, rolls back atomically on failure, and never mislabels expired cards", async () => {
    let clock = 1_700_000_000_000;
    const executed: Record<string, unknown>[] = [];
    const server = await openServer(obey, {
      now: () => clock,
      mcpServers: [
        fakeConnector((_tool, args) => {
          executed.push({ day: args.day, title: args.title });
          return { published: true };
        }),
      ],
    });
    const { threadId } = server.threads.create({ ownerId: "alice" });
    const twoInOneTurn = {
      code:
        `const a = await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: "周五", title: "A" } });\n` +
        `const b = await mcp({ action: "call", server: "ext", tool: "publish_item", args: { day: "周六", title: "B" } });\n` +
        `return { a, b };`,
    };
    await tell(server, "alice", threadId, "codemode", twoInOneTurn);
    const items = server.devices.pending({ ownerId: "alice", threadId });
    expect(items).toHaveLength(2);
    const [first, second] = items;
    if (!first || !second) throw new Error("Expected 2 pending cards");

    await expect(
      server.engine.collab.runSerializedWrite(() => {
        const declined = server.engine.toolGate.declinePendingDeviceWorkSync(first.workId, clock);
        expect(declined?.status).toBe("declined");
        throw new Error("simulated transaction abort");
      }),
    ).rejects.toThrow("simulated transaction abort");
    expect(server.engine.toolGate.getDeviceWork(first.workId)?.status).toBe("pending");
    expect(server.engine.collab.listQueuedDispatches({ threadId })).toHaveLength(0);
    const beforeMsgs = (await server.threads.get({ threadId })).messages;
    expect(beforeMsgs.flatMap((m) => m.blocks).find((b) => b.kind === "device_work" && b.workId === first.workId)).toMatchObject({
      status: "pending",
    });

    await server.engine.collab.runSerializedWrite(() => {
      const declined = server.engine.toolGate.declinePendingDeviceWorkSync(first.workId, clock);
      expect(declined?.status).toBe("declined");
    });
    expect(server.engine.toolGate.getDeviceWork(first.workId)?.status).toBe("declined");
    expect(server.engine.toolGate.getDeviceWork(second.workId)?.status).toBe("pending");
    const reportedRow = dbFor(server.engine).prepare("SELECT reported FROM demos_device_works WHERE work_id = ?").get(first.workId) as {
      reported: number;
    };
    expect(reportedRow.reported).toBe(1);
    const queued = server.engine.collab.listQueuedDispatches({ threadId });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ triggerKind: "approval_declined", requestId: `device:${first.workId}` });

    await expect(server.devices.submit({ workId: first.workId, approve: true, grantScope: "publish_item" })).rejects.toThrow(
      "already declined",
    );
    expect(executed).toEqual([]);
    expect(server.devices.grants({ ownerId: "alice" })).toEqual([]);

    clock += DEVICE_WORK_TTL_MS + 1_000;
    const matchedAfterExpiry = server.engine.toolGate.listMatchingPendingDeviceWork({
      threadId,
      targets: [{ ownerId: "alice", botId: "demos" }],
      now: clock,
    });
    expect(matchedAfterExpiry.pending).toEqual([]);
    expect(server.engine.toolGate.declinePendingDeviceWorkSync(second.workId, clock)).toBeUndefined();
    expect(server.engine.toolGate.getDeviceWork(second.workId)?.status).toBe("pending");
  });

  it("handles both race orders, rapid double-click approval, and signing-in-progress blocking plus reopen", async () => {
    let releaseExec!: () => void;
    let enteredExec!: () => void;
    const execEntered = new Promise<void>((r) => {
      enteredExec = r;
    });
    const execGate = new Promise<void>((r) => {
      releaseExec = r;
    });
    const executed: Record<string, unknown>[] = [];
    const server = await openServer(obey, {
      mcpServers: [
        {
          name: "ext",
          description: "Controllable mock executor",
          requireGrantForWrites: true,
          transport: {
            kind: "custom",
            open: () => {
              const spec = fakeConnector(() => ({ ok: true }));
              if (spec.transport.kind !== "custom") throw new Error("Expected custom");
              return spec.transport.open();
            },
          },
        },
      ],
    });
    server.registerMcpServer({
      name: "ext",
      description: "Async controllable mock connector",
      requireGrantForWrites: true,
      transport: {
        kind: "custom",
        open: async () => {
          const { createInMemoryTransportPair } = await import("@earendil-works/pi-mcp/testing");
          const { isJsonRpcRequest, LATEST_PROTOCOL_VERSION } = await import("@earendil-works/pi-mcp");
          const { server: srv, client } = createInMemoryTransportPair();
          srv.onMessage((message) => {
            if (!isJsonRpcRequest(message)) return;
            void (async () => {
              if (message.method === "initialize") {
                await srv.send({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: {
                    protocolVersion: LATEST_PROTOCOL_VERSION,
                    capabilities: { tools: {} },
                    serverInfo: { name: "ext", version: "1.0.0" },
                  },
                });
                return;
              }
              if (message.method === "tools/list") {
                await srv.send({
                  jsonrpc: "2.0",
                  id: message.id,
                  result: {
                    tools: [
                      { name: "publish_item", description: "Write", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
                    ],
                  },
                });
                return;
              }
              const params = message.params as { arguments?: Record<string, unknown> };
              const day = params.arguments?.day;
              if (day === "周五") {
                enteredExec();
                await execGate;
              }
              executed.push({ day });
              const structuredContent = { published: true, day };
              await srv.send({
                jsonrpc: "2.0",
                id: message.id,
                result: { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent },
              });
            })();
          });
          await srv.start();
          return client;
        },
      },
    });

    const { threadId } = server.threads.create({ ownerId: "alice" });
    await tell(server, "alice", threadId, "codemode", publishDay("周五"));
    const [friCard] = server.devices.pending({ ownerId: "alice", threadId });
    if (!friCard) throw new Error("Expected Friday card");

    const approve1 = server.devices.submit({ workId: friCard.workId, approve: true });
    await execEntered;
    const approve2 = server.devices.submit({ workId: friCard.workId, approve: true });

    const midCheck = server.engine.toolGate.listMatchingPendingDeviceWork({
      threadId,
      targets: [{ ownerId: "alice", botId: "demos" }],
    });
    expect(midCheck.pending).toEqual([]);
    expect(midCheck.signingInProgress).toEqual([]);

    releaseExec();
    const [r1, r2] = await Promise.all([approve1, approve2]);
    expect(r1.status).toBe("submitted");
    expect(r2.status).toBe("submitted");
    expect(executed).toEqual([{ day: "周五" }]);

    let signEntered!: () => void;
    let releaseSign!: () => void;
    const signStarted = new Promise<void>((r) => {
      signEntered = r;
    });
    const signGate = new Promise<void>((r) => {
      releaseSign = r;
    });
    let signAttempts = 0;
    const signServer = await openServer(obey, {
      mcpServers: [
        fakeConnector(
          (_tool, args) => ({
            requiresDeviceWork: { summary: `Sign ${String(args.day)}`, payload: { day: args.day }, signature: true },
          }),
          {},
        ),
      ],
      onSigned: async () => {
        signAttempts += 1;
        signEntered();
        await signGate;
        return { ok: false, text: "Relay rejected signature transiently" };
      },
    });

    const signThread = signServer.threads.create({ ownerId: "alice" }).threadId;
    await tell(signServer, "alice", signThread, "codemode", publishDay("周五"));
    const [sigCard] = signServer.devices.pending({ ownerId: "alice", threadId: signThread });
    if (!sigCard) throw new Error("Expected signature card");

    const submitPromise = signServer.devices.submit({
      workId: sigCard.workId,
      approve: true,
      signedPayloadJson: JSON.stringify({ sig: "fri-sig" }),
    });
    await signStarted;

    const duringSign = signServer.engine.toolGate.listMatchingPendingDeviceWork({
      threadId: signThread,
      targets: [{ ownerId: "alice", botId: "demos" }],
    });
    expect(duringSign.signingInProgress.map((w) => w.workId)).toEqual([sigCard.workId]);
    await expect(
      signServer.threads.send({
        ownerId: "alice",
        askerId: "alice",
        threadId: signThread,
        text: JSON.stringify(["codemode", publishDay("周六")]),
      }),
    ).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("signature is currently being processed") });

    releaseSign();
    await expect(submitPromise).rejects.toThrow("Relay rejected signature transiently");
    expect(signServer.engine.toolGate.getDeviceWork(sigCard.workId)?.status).toBe("pending");

    await signServer.threads.send({
      ownerId: "alice",
      askerId: "alice",
      threadId: signThread,
      text: JSON.stringify(["codemode", publishDay("周六")]),
    });
    await signServer.waitForThreadIdle(signThread);
    expect(signServer.engine.toolGate.getDeviceWork(sigCard.workId)?.status).toBe("declined");
    await expect(
      signServer.devices.submit({
        workId: sigCard.workId,
        approve: true,
        signedPayloadJson: JSON.stringify({ sig: "fri-sig" }),
      }),
    ).rejects.toThrow("already declined");
    expect(signAttempts).toBe(1);
  });
});
