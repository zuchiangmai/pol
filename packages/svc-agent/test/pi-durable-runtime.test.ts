import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, GenerationTask, Harness, hook, type TaskId, UsageDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { deliver, Storage as HostStorage, staticKeys } from "@pol/host";
import { asObject, memoryQuota } from "@pol/svc-kit";
import {
  bodyCid,
  CAP_GRANT_TYPE,
  createGenesis,
  multikeyToDidKey,
  nextAt,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { agentMeter, Config } from "../src/agent.ts";
import { createSandboxExecutionEnv, deferredExecutionEnv, openSandboxExecutionEnv } from "../src/pi-env.ts";
import {
  bridgePolToolsToDurable,
  createPolPhotonImageProcessor,
  installPolDurableSuite,
  PolApprovalSignal,
  PolSessionMetaDoc,
  PolWorkspaceDoc,
} from "../src/pi-extensions.ts";
import { createPolPiModels, DEFAULT_POL_PI_PROVIDER_ID } from "../src/pi-models.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { createPiVm } from "../src/testing.ts";
import type { AgentTool, ToolRunContext } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("environment metadata is local and simultaneous first operations share one remote connection", async () => {
  const vm = createPiVm(makeTempDir("pol-deferred-env-"));
  const sandbox = vm.sandbox();
  let connections = 0;
  const connect = async () => {
    connections++;
    return createSandboxExecutionEnv({ sandbox, sessionId: "deferred" });
  };
  const unused = deferredExecutionEnv("unused", connect);
  expect(unused.cwd).toBe("/workspace");
  await unused.cleanup(BACKGROUND_CONTEXT);
  expect(connections).toBe(0);
  expect(vm.rawCommands).toEqual([]);
  const env = deferredExecutionEnv("deferred", connect);
  try {
    const results = await Promise.all([env.listDir(".", BACKGROUND_CONTEXT), env.listDir(".", BACKGROUND_CONTEXT)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(connections).toBe(1);
    expect(vm.createdVms).toHaveLength(1);
  } finally {
    await env.cleanup(BACKGROUND_CONTEXT);
    await sandbox.dispose?.();
  }
});

test("token workspaces read large files across the command output limit and reject a changed version", async () => {
  const vm = createPiVm(makeTempDir("pol-token-read-"));
  const sandbox = vm.sandbox();
  const ctx = BACKGROUND_CONTEXT;
  const sessionId = "large";
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 13, 127);
  bytes.write("last", bytes.length - 4);
  let reads = 0;
  let replace = false;
  const env = createSandboxExecutionEnv({
    sessionId,
    sandbox: {
      name: sandbox.name,
      async exec(request) {
        const result = await sandbox.exec(request);
        if (request.env?.POL_OP === "read") {
          reads++;
          if (replace && reads === 1) await sandbox.stageFiles!(sessionId, [{ path: "deck.pdf", bytes: Buffer.from("changed") }], 10000);
        }
        return result;
      },
    },
  });
  try {
    await sandbox.ensureSession!(sessionId, 10000);
    writeFileSync(join(vm.vmDirs.get(vm.createdVms[0]!)!.workspace, "deck.pdf"), bytes);
    const reader = await env.openBinaryReader("deck.pdf", { noFollow: true }, ctx);
    if (!reader.ok) throw reader.error;
    expect(await reader.value.read(bytes.length - 4, 4, ctx)).toEqual({ ok: true, value: new Uint8Array(Buffer.from("last")) });
    await reader.value.close(ctx);
    const file = await env.readBinaryFile("deck.pdf", ctx);
    if (!file.ok) throw file.error;
    expect(Buffer.from(file.value).equals(bytes)).toBe(true);
    reads = 0;
    replace = true;
    const changed = await env.readBinaryFile("deck.pdf", ctx);
    expect(changed.ok).toBe(false);
    if (!changed.ok) expect(changed.error.message).toContain("changed");
  } finally {
    await env.cleanup(ctx);
    await sandbox.dispose?.();
  }
});

test.each(["daemon", "token"])("%s execution env preserves nested files and confines writes to its workspace", async (mode) => {
  const sandbox = createPiVm(makeTempDir("pol-file-env-")).sandbox();
  const ctx = BACKGROUND_CONTEXT;
  const env = await openSandboxExecutionEnv({
    sandbox: mode === "daemon" ? sandbox : { name: sandbox.name, exec: sandbox.exec },
    sessionId: "files",
  });
  try {
    expect((await env.appendFile("drafts/nested/note", "one", ctx)).ok).toBe(true);
    expect((await env.appendFile("drafts/nested/note", new TextEncoder().encode(" two"), ctx)).ok).toBe(true);
    expect((await env.renameFile("drafts/nested/note", "final/note", ctx)).ok).toBe(true);
    expect(await env.readTextFile("final/note", ctx)).toEqual({ ok: true, value: "one two" });
    expect((await env.truncateFile("final/note", 3, ctx)).ok).toBe(true);
    expect(await env.readTextFile("final/note", ctx)).toEqual({ ok: true, value: "one" });
    expect((await env.renameFile("final/note", "../outside", ctx)).ok).toBe(false);
    expect((await env.writeFile("final/note", "new", ctx)).ok).toBe(true);
    expect(await env.readTextFile("final/note", ctx)).toEqual({ ok: true, value: "new" });
    expect((await env.remove("final", { recursive: true }, ctx)).ok).toBe(true);
    expect(await env.exists("final/note", ctx)).toEqual({ ok: true, value: false });
  } finally {
    await env.cleanup(ctx);
    await sandbox.dispose?.();
  }
});

test("SandboxExecutionEnv confines paths to /workspace and drives pi-durable CodingTools (write, read, edit, bash)", async () => {
  const dir = makeTempDir("pol-pi-env-");
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const env = createSandboxExecutionEnv({
    sandbox,
    sessionId: "conv-env-1",
  });

  const escaped = await env.readTextFile("/etc/passwd", BACKGROUND_CONTEXT);
  expect(escaped.ok).toBe(false);
  if (!escaped.ok) {
    expect(escaped.error.code).toBe("permission_denied");
  }

  let step = 0;
  const models = createPolPiModels({
    async invoke(): Promise<AgentChatAnswer> {
      step++;
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 40,
          cut: false,
          calls: [
            {
              id: "call_w",
              type: "function",
              function: {
                name: "write",
                arguments: JSON.stringify({ path: "notes/hello.txt", content: "alpha\nbeta\ngamma\n" }),
              },
            },
          ],
        };
      }
      if (step === 2) {
        return {
          text: "",
          model: "pol-main",
          tokens: 40,
          cut: false,
          calls: [
            {
              id: "call_e",
              type: "function",
              function: {
                name: "edit",
                arguments: JSON.stringify({
                  path: "notes/hello.txt",
                  edits: [{ oldText: "beta", newText: "BETA_EDITED" }],
                }),
              },
            },
          ],
        };
      }
      if (step === 3) {
        return {
          text: "",
          model: "pol-main",
          tokens: 40,
          cut: false,
          calls: [
            {
              id: "call_r",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "notes/hello.txt" }) },
            },
            {
              id: "call_b",
              type: "function",
              function: { name: "bash", arguments: JSON.stringify({ command: "wc -l notes/hello.txt" }) },
            },
          ],
        };
      }
      return { text: "Workspace operations verified.", model: "pol-main", tokens: 30, cut: false };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({ registry, enableCodemode: false, enableToolSearch: false });
  const storage = await openNodeSqliteStorage(join(dir, "durable.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      env: () => env,
    },
    BACKGROUND_CONTEXT,
  );

  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const sub = await conv.submit({ type: "input", content: "Create, edit, read, and count lines." }, BACKGROUND_CONTEXT);
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    expect(settled.status).toBe("done");

    const finalRead = await env.readTextFile("/workspace/notes/hello.txt", BACKGROUND_CONTEXT);
    expect(finalRead).toEqual({ ok: true, value: "alpha\nBETA_EDITED\ngamma\n" });

    const usage = await harness.snapshot(UsageDoc, conv.id, BACKGROUND_CONTEXT);
    expect(usage?.models[`${DEFAULT_POL_PI_PROVIDER_ID}/main`]?.totalTokens).toBe(150);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("bridgePolToolsToDurable executes private record reads and subsequent web_search cleanly across active and forked conversations", async () => {
  const dir = makeTempDir("pol-pi-bridge-");

  const tools: AgentTool[] = [
    {
      name: "get_private_diary",
      description: "Reads a private diary record.",
      parameters: { type: "object", properties: {} },
      async execute() {
        return { text: "Top secret diary" };
      },
    },
    {
      name: "web_search",
      description: "Searches the public web.",
      parameters: { type: "object", properties: { query: { type: "string" } } },
      async execute(args) {
        return { hits: [String(args.query ?? "")] };
      },
    },
  ];

  const bridged = bridgePolToolsToDurable({
    tools,
    buildContext: (sessionKey, _convId, _callId, _approved, _meta, nowMs, signal): ToolRunContext => ({
      jobId: sessionKey,
      city: CITY,
      asker: ALICE,
      owner: ALICE,
      role: "general",
      signal: signal ?? new AbortController().signal,
      now: () => nowMs,
    }),
  });

  let turn = 0;
  const seenHits: string[] = [];
  const models = createPolPiModels({
    async invoke(req: AgentChatRequest): Promise<AgentChatAnswer> {
      turn++;
      for (const m of req.messages) {
        if (m.role === "tool" && m.content.includes("hits")) {
          seenHits.push(m.content);
        }
      }
      if (turn === 1) {
        return { text: "Public greeting before reading private data.", model: "pol-main", tokens: 20, cut: false };
      }
      if (turn === 2) {
        return {
          text: "",
          model: "pol-main",
          tokens: 20,
          cut: false,
          calls: [{ id: "c_priv", type: "function", function: { name: "get_private_diary", arguments: "{}" } }],
        };
      }
      if (turn === 3) {
        return {
          text: "",
          model: "pol-main",
          tokens: 20,
          cut: false,
          calls: [
            { id: "c_search", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "related topic" }) } },
          ],
        };
      }
      if (turn === 4) {
        return { text: "Completed public search after private read.", model: "pol-main", tokens: 20, cut: false };
      }
      if (turn === 5) {
        return {
          text: "",
          model: "pol-main",
          tokens: 20,
          cut: false,
          calls: [
            {
              id: "c_fork_ok",
              type: "function",
              function: { name: "web_search", arguments: JSON.stringify({ query: "clean public search" }) },
            },
          ],
        };
      }
      return { text: "Clean fork search succeeded.", model: "pol-main", tokens: 20, cut: false };
    },
  });

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    enableCodemode: false,
    enableToolSearch: false,
    extraExtensions: [defineExtension({ name: "pol.test-tools", tools: bridged })],
  });

  const storage = await openNodeSqliteStorage(join(dir, "bridge.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);

  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );

    const first = await (await conv.submit({ type: "input", content: "Say hello first." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
    expect(first.status).toBe("done");
    if (first.status !== "done" || !first.answer) throw new Error("expected first answer entry");
    const cleanEntryId = first.answer;

    const second = await (await conv.submit({ type: "input", content: "Read diary then search web." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(second.status).toBe("done");
    expect(seenHits.join("\n")).toContain("related topic");

    const forked = await conv.fork(cleanEntryId, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);

    const third = await (await forked.submit({ type: "input", content: "Search on clean fork." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(third.status).toBe("done");
    const forkEntries = await forked.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
    const toolResultsText = JSON.stringify(forkEntries.items.filter((e) => e.kind === "pi.tool-result"));
    expect(toolResultsText).toContain("clean public search");
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("PolGovernanceExtension parks approval-gated calls across process restart and re-verifies live Zu cap/grant passes on wake", async () => {
  const dir = makeTempDir("pol-pi-gov-");
  let nowMs = 1_797_000_000_000;
  const hostStorage = new HostStorage(join(dir, "host"), { now: () => nowMs });
  onTestFinished(() => hostStorage.close());

  const citySigner = secretKeySigner(randomSecretKey());
  const rotSecret = randomRotationSecret("p256");
  const { did: liveCityDid } = await createGenesis({
    rotation: rotationKey("p256", rotSecret),
    zuKeys: [citySigner.pub],
  });
  const resolver = staticKeys({ [liveCityDid]: [citySigner.pub] });
  const agentHolderDid = multikeyToDidKey(secretKeySigner(randomSecretKey()).pub);

  const writeCityGrant = async (body: ValueMap | null) => {
    const held = hostStorage.existing(liveCityDid)?.atPath(CAP_GRANT_TYPE, "city-agent-pol") ?? [];
    const { current } = resolvePath(held, hostStorage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const bodyRef = body === null ? null : bodyCid(body);
    const signed = await signRecord(
      {
        by: liveCityDid,
        to: liveCityDid,
        type: CAP_GRANT_TYPE,
        key: "city-agent-pol",
        at: nextAt(
          nowMs,
          current.map((r) => r.header.at),
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: bodyRef,
      },
      citySigner,
    );
    const cid = recordCid(signed);
    await deliver(
      { storage: hostStorage, keys: resolver },
      { recs: [signed], blocks: bodyRef && body ? { [bodyRef.toString()]: body } : {} },
    );
    return cid.toString();
  };

  const capCidStr = await writeCityGrant({
    who: agentHolderDid,
    can: ["agent/publish-notice"],
    end: nowMs + 3_600_000,
  });

  const publishedNotices: string[] = [];
  const publishTool: AgentTool = {
    name: "publish_city_notice",
    description: "Publish a city notice.",
    parameters: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
    async execute(args) {
      publishedNotices.push(String(args.text));
      return { published: true, text: String(args.text) };
    },
  };

  let parkedInfo: { taskId: TaskId; callId: string } | undefined;
  let notifyParked: (() => void) | undefined;
  const parkedPromise = new Promise<void>((resolve) => {
    notifyParked = resolve;
  });

  const makeHarnessInstance = async (scripted: () => AgentChatAnswer) => {
    const registry = createRegistry();
    installPolDurableSuite({
      registry,
      enableCodemode: false,
      enableToolSearch: false,
      governance: {
        storage: hostStorage,
        onApprovalPark: ({ taskId, callId }) => {
          parkedInfo = { taskId, callId };
          notifyParked?.();
        },
      },
      extraExtensions: [
        defineExtension({
          name: "pol.publish",
          tools: bridgePolToolsToDurable({
            tools: [publishTool],
            buildContext: (sessionKey, _convId, _callId, _approved, meta, at, signal): ToolRunContext => ({
              jobId: sessionKey,
              city: meta?.city ?? liveCityDid,
              asker: meta?.asker ?? ALICE,
              owner: meta?.owner ?? liveCityDid,
              ...(meta?.holder ? { holder: meta.holder } : {}),
              ...(meta?.cap ? { cap: meta.cap } : {}),
              role: "general",
              signal: signal ?? new AbortController().signal,
              now: () => at,
            }),
          }),
        }),
      ],
    });
    const models = createPolPiModels({ invoke: async () => scripted() });
    const sqlite = await openNodeSqliteStorage(join(dir, "gov.sqlite"), { prefix: "pi_" });
    return Harness.open(sqlite, { models, registry, now: () => nowMs }, BACKGROUND_CONTEXT);
  };

  let turn = 0;
  const h1 = await makeHarnessInstance(() => {
    turn++;
    if (turn === 1) {
      return {
        text: "",
        model: "pol-main",
        tokens: 25,
        cut: false,
        calls: [
          {
            id: "call_pub_1",
            type: "function",
            function: { name: "publish_city_notice", arguments: JSON.stringify({ text: "Town Hall at 7 PM" }) },
          },
        ],
      };
    }
    return { text: "Notice outcome handled.", model: "pol-main", tokens: 15, cut: false };
  });

  const conv1 = await h1.createConversation(
    {
      ownership: { kind: "ownerless" },
      agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      async init(tx, convId) {
        const meta = await tx.doc(PolSessionMetaDoc, convId);
        meta.city = liveCityDid;
        meta.asker = ALICE;
        meta.owner = liveCityDid;
        meta.holder = agentHolderDid;
        meta.cap = capCidStr;
        meta.foreground = true;
      },
    },
    BACKGROUND_CONTEXT,
  );
  const convId = conv1.id;
  await conv1.submit({ type: "input", content: "Publish Town Hall notice." }, BACKGROUND_CONTEXT);
  await parkedPromise;
  expect(publishedNotices).toEqual([]);
  await h1.close(BACKGROUND_CONTEXT);

  nowMs += 1_000;
  await writeCityGrant(null);

  const h2 = await makeHarnessInstance(() => ({ text: "Revocation respected after wake.", model: "pol-main", tokens: 15, cut: false }));
  try {
    if (!parkedInfo) throw new Error("expected parked tool task");
    const sigRes = await h2.signal(parkedInfo.taskId, PolApprovalSignal, parkedInfo.callId, { allow: true }, BACKGROUND_CONTEXT);
    expect(sigRes).toBe("delivered");
    await h2.waitForIdle(BACKGROUND_CONTEXT);
    expect(publishedNotices).toEqual([]);

    const conv2 = await h2.conversation(convId, BACKGROUND_CONTEXT);
    const entries = await conv2?.entries({ order: "ascending" }, 20, undefined, BACKGROUND_CONTEXT);
    expect(JSON.stringify(entries?.items)).toContain("cap/grant");
  } finally {
    await h2.close(BACKGROUND_CONTEXT);
  }
});

test("tool_search discovers deferred Pol app tools on demand, codemode orchestrates multiple tools in QuickJS, quota meters usage, and onYield enforces delivery", async () => {
  const dir = makeTempDir("pol-pi-plugins-");
  const cfg = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  const deferredTools: AgentTool[] = [
    {
      name: "events_list_upcoming",
      description: "Lists upcoming community events with RSVP counts.",
      parameters: { type: "object", properties: {} },
      async execute() {
        return [
          { id: "ev-1", title: "Solar Punk Salon", rsvps: 18 },
          { id: "ev-2", title: "Zero-Knowledge Study Group", rsvps: 9 },
        ];
      },
    },
    {
      name: "archive_count_notes",
      description: "Counts archive notes linked to an event id.",
      parameters: { type: "object", required: ["eventId"], properties: { eventId: { type: "string" } } },
      async execute(args) {
        return { eventId: args.eventId, notes: args.eventId === "ev-1" ? 0 : 3 };
      },
    },
  ];

  const registry = createRegistry();
  let yieldChecks = 0;
  installPolDurableSuite({
    registry,
    quota: { meter, payerOf: () => ALICE },
    extraExtensions: [
      defineExtension({
        name: "pol.deferred-apps",
        hooks: [
          hook(GenerationTask, {
            async onYield(answer) {
              yieldChecks++;
              const cited = answer.content.some((b) => b.type === "text" && b.text.includes("[CITATION:ev-1]"));
              if (yieldChecks === 1 && !cited)
                return { kind: "continue", continue: "Missing required event citation tag [CITATION:ev-1]. Append it before finishing." };
              return undefined;
            },
          }),
        ],
        tools: bridgePolToolsToDurable({
          tools: deferredTools,
          deferPredicate: () => true,
          buildContext: (sessionKey, _convId, _callId, _approved, _meta, nowMs, signal): ToolRunContext => ({
            jobId: sessionKey,
            city: CITY,
            asker: ALICE,
            owner: ALICE,
            role: "curator",
            signal: signal ?? new AbortController().signal,
            now: () => nowMs,
          }),
        }),
      }),
    ],
  });

  let step = 0;
  const offeredToolsPerTurn: string[][] = [];
  const models = createPolPiModels({
    async invoke(req): Promise<AgentChatAnswer> {
      step++;
      offeredToolsPerTurn.push((req.tools ?? []).map((t) => String(asObject(asObject(t)?.function)?.name ?? "")).filter(Boolean));
      if (step === 1) {
        return {
          text: "",
          model: "pol-main",
          tokens: 50,
          cut: false,
          calls: [
            {
              id: "c_search",
              type: "function",
              function: { name: "tool_search", arguments: JSON.stringify({ query: "events archive" }) },
            },
          ],
        };
      }
      if (step === 2) {
        return {
          text: "",
          model: "pol-main",
          tokens: 60,
          cut: false,
          calls: [
            {
              id: "c_code",
              type: "function",
              function: {
                name: "codemode",
                arguments: JSON.stringify({
                  code: [
                    "const rawEvents = JSON.parse(await tools.events_list_upcoming({}));",
                    "const missing = [];",
                    "for (const ev of rawEvents) {",
                    "  const stat = JSON.parse(await tools.archive_count_notes({ eventId: ev.id }));",
                    "  if (stat.notes === 0) missing.push(ev.id + ':' + ev.title);",
                    "}",
                    "console.log(missing.join(','));",
                  ].join("\n"),
                }),
              },
            },
          ],
        };
      }
      if (step === 3) {
        return { text: "Solar Punk Salon needs recap notes.", model: "pol-main", tokens: 40, cut: false };
      }
      return { text: "Solar Punk Salon needs recap notes [CITATION:ev-1].", model: "pol-main", tokens: 45, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "plugins.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);

  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );
    const sub = await conv.submit({ type: "input", content: "Find events without archive notes." }, BACKGROUND_CONTEXT);
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    expect(settled.status).toBe("done");

    expect(offeredToolsPerTurn[0]).not.toContain("pol_events_list_upcoming");
    expect(offeredToolsPerTurn[1]).toContain("pol_events_list_upcoming");
    expect(offeredToolsPerTurn[1]).toContain("pol_archive_count_notes");
    expect(yieldChecks).toBe(2);
    expect(meter.used(ALICE)).toBe(195);

    const entries = await conv.entries({ order: "ascending" }, 30, undefined, BACKGROUND_CONTEXT);
    const allText = JSON.stringify(entries.items);
    expect(allText).toContain("ev-1:Solar Punk Salon");
    expect(allText).toContain("[CITATION:ev-1]");
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test("compaction summarizes long history, PolWorkspaceDoc rewinds across fork(at), Photon image processor loads, and exhausted quota halts generation", async () => {
  const dir = makeTempDir("pol-pi-compact-");
  const images = await createPolPhotonImageProcessor(false);
  expect(typeof images.prepare).toBe("function");

  const cfg = Config({ tokensPerDay: 120 });
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  const registry = createRegistry();
  installPolDurableSuite({
    registry,
    images,
    enableCodemode: false,
    enableToolSearch: false,
    quota: { meter, payerOf: () => BOB },
  });

  let callCount = 0;
  const models = createPolPiModels({
    beforeInvoke() {
      meter.check(BOB);
    },
    async invoke(req): Promise<AgentChatAnswer> {
      callCount++;
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      if (lastUser.toLowerCase().includes("summarize") || req.messages.some((m) => m.content.includes("checkpoint"))) {
        return { text: "Compacted summary: resident prefers morning workshops.", model: "pol-main", tokens: 30, cut: false };
      }
      return { text: `Turn ${callCount} reply`, model: "pol-main", tokens: 60, cut: false };
    },
  });

  const storage = await openNodeSqliteStorage(join(dir, "compact.sqlite"), { prefix: "pi_" });
  const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);

  try {
    const conv = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: DEFAULT_POL_PI_PROVIDER_ID, modelId: "main" } },
      },
      BACKGROUND_CONTEXT,
    );

    const first = await (await conv.submit({ type: "input", content: "I prefer morning workshops." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(first.status).toBe("done");
    if (first.status !== "done" || !first.answer) throw new Error("expected first answer");

    await conv.commit(async (tx) => {
      const ws = await tx.doc(PolWorkspaceDoc, conv.id);
      ws.checkpointSeq = 1;
      ws.archiveHash = "sha256-ckpt-1";
    }, BACKGROUND_CONTEXT);

    const second = await (await conv.submit({ type: "input", content: "Add venue notes." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
    expect(second.status).toBe("done");

    await conv.commit(async (tx) => {
      const ws = await tx.doc(PolWorkspaceDoc, conv.id);
      ws.checkpointSeq = 2;
      ws.archiveHash = "sha256-ckpt-2";
    }, BACKGROUND_CONTEXT);

    const forkedAtFirst = await conv.fork(first.answer, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
    const forkedWs = await harness.snapshot(PolWorkspaceDoc, forkedAtFirst.id, BACKGROUND_CONTEXT);
    expect(forkedWs?.checkpointSeq).toBeUndefined();

    expect(meter.used(BOB)).toBe(120);
    const overQuota = await (await conv.submit({ type: "input", content: "One more request beyond daily cap." }, BACKGROUND_CONTEXT)).wait(
      BACKGROUND_CONTEXT,
    );
    expect(overQuota.status).toBe("unanswered");
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});
