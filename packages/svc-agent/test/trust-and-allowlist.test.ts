import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Happening, publicEventCommands, publicEventIndex } from "@pol/app-kit/kinds";
import { Storage } from "@pol/host";
import { asObject, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context, createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { AgentToolsService, agentMeter, agentProvider, Config, parsePersonalAllowlist } from "../src/agent.ts";
import { registerPublicReads } from "../src/host-reads.ts";
import { canReadRecordScope, classifyRecordScope, classifyStoredRecordScope } from "../src/record-scope.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createBuiltinTools, needsComputer, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const CAROL = "did:zu:dddddddddddddddddddddddd";

async function putRecord(storage: Storage, by: string, to: string, type: string, key: string, body: ValueMap, at: number) {
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord(
    {
      by,
      to,
      type,
      key,
      prev: [],
      at,
      body: bCid,
    },
    signer,
  );
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
  }, at);
  return cid;
}

test("classifyRecordScope and record tools keep archive body.private === true records private to their author", async () => {
  expect(classifyRecordScope({ by: ALICE, type: "arc/item", body: { title: "Private transcript", private: true } }).readers).toEqual(
    new Set([ALICE]),
  );

  const dir = mkdtempSync(join(tmpdir(), "pol-agent-private-flag-"));
  const storage = new Storage(dir);
  try {
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "private-zutalk-1",
      { title: "Old shirt tote bag workshop", text: "80 signed up, 18 attended, 0 finished.", private: true },
      1_000,
    );
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "public-zutalk-1",
      { title: "Public community notes", text: "Everyone can read this note." },
      2_000,
    );

    const tools = new ToolRegistry(
      createBuiltinTools({
        storage,
        getSandbox: () => undefined,
        sandboxTimeoutMs: 5_000,
        listServices: () => [],
      }),
    );

    const search = tools.get("search_records");
    const get = tools.get("get_record");
    expect(search).toBeDefined();
    expect(get).toBeDefined();

    const makeCtx = (asker: string) => ({
      city: CITY,
      asker,
      owner: asker,
      jobId: `job-${asker}`,
      signal: new AbortController().signal,
    });
    const bobSearch = asObject(await search?.execute({ query: "tote bag", type: "arc/item" }, makeCtx(BOB)));
    const bobMatches = Array.isArray(bobSearch?.records) ? bobSearch.records : [];
    expect(bobMatches).toEqual([]);

    const bobPrivate = asObject(await get?.execute({ by: ALICE, type: "arc/item", key: "private-zutalk-1" }, makeCtx(BOB)));
    expect(bobPrivate).toMatchObject({ found: false, error: expect.stringMatching(/private/i) });
    const bobPublic = asObject(await get?.execute({ by: ALICE, type: "arc/item", key: "public-zutalk-1" }, makeCtx(BOB)));
    expect(asObject(bobPublic?.body)?.title).toBe("Public community notes");
    const aliceSearch = asObject(await search?.execute({ query: "tote bag", type: "arc/item" }, makeCtx(ALICE)));
    const aliceMatches = Array.isArray(aliceSearch?.records) ? aliceSearch.records : [];
    expect(aliceMatches.some((row) => asObject(row)?.key === "private-zutalk-1")).toBe(true);

    const alicePrivate = asObject(await get?.execute({ by: ALICE, type: "arc/item", key: "private-zutalk-1" }, makeCtx(ALICE)));
    expect(asObject(alicePrivate?.body)?.text).toContain("18 attended");
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("propose_draft blocks Post/Archive/Bulletin targets with a deliver_draft redirect and marks generic approvals non-persisted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-m1-guard-"));
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({});
  const keys = new KeyState("test-key");
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));
  let step = 0;
  let redirectNotice = "";

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools: new ToolRegistry(
      createBuiltinTools({
        getSandbox: () => undefined,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
        listServices: () => [],
      }),
    ),
    keys,
    completer: {
      provider: "mock",
      model: "mock-model",
      chat: async (req) => {
        step += 1;
        if (step === 1) {
          return {
            text: "",
            model: "mock-model",
            tokens: 10,
            cut: false,
            calls: [
              {
                id: "c_post_wrong",
                type: "function",
                function: {
                  name: "propose_draft",
                  arguments: JSON.stringify({
                    type: "post/draft",
                    key: "draft-1",
                    summary: "Save short post",
                    body: { text: "18 attended" },
                  }),
                },
              },
            ],
          };
        }
        if (step === 2) {
          redirectNotice = [...req.messages].reverse().find((m) => m.role === "tool")?.content ?? "";
          return {
            text: "",
            model: "mock-model",
            tokens: 10,
            cut: false,
            calls: [
              {
                id: "c_deliver",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "Workshop Recap",
                    body: {
                      lang: "zh-Hans",
                      lead: "18 attended.",
                      blocks: [{ kind: "paragraph", text: "18 attended." }],
                    },
                  }),
                },
              },
            ],
          };
        }
        return { text: "Draft is ready in the canvas.", model: "mock-model", tokens: 10, cut: false };
      },
    },
    meter,
    getSandbox: () => undefined,
    is: (asker) => asker === ALICE,
    now: () => 10_000,
  });

  try {
    const started = await provider.call("start", { bot: "pol", ask: "Save a short post draft" }, { asker: ALICE, to: CITY });
    await runner.drain();

    const final = await provider.call("get", { job: String(started.job) }, { asker: ALICE, to: CITY });
    expect(final.state).toBe("done");
    expect(redirectNotice).toContain("pol_deliver_draft");
    expect(Array.isArray(final.deliverables) ? final.deliverables : []).toHaveLength(1);
    const proposeTool = createBuiltinTools({
      getSandbox: () => undefined,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
      listServices: () => [],
    }).find((t) => t.name === "propose_draft");
    const res = asObject(
      await proposeTool?.execute(
        { type: "note/item", key: "n1", summary: "Note", body: { ok: true } },
        { city: CITY, asker: ALICE, owner: ALICE, jobId: "j1", signal: new AbortController().signal },
      ),
    );
    expect(res).toMatchObject({ approved: true, persisted: false, saved: false });
  } finally {
    await runner.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("personalAllowlist hot-grants personal assistant access per DID without granting coordinator city authority", async () => {
  expect(() => Config({ personalAllowlist: "not-a-did" })).toThrow(/did:/i);
  expect([...parsePersonalAllowlist(`${BOB}, ${CAROL}\n`)]).toEqual([BOB, CAROL]);

  const dir = mkdtempSync(join(tmpdir(), "pol-agent-allowlist-"));
  const store = await AgentStore.open(agentDbPath(dir));
  const cfg = Config({ who: "coordinator" });
  const keys = new KeyState("test-key");
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));

  const { provider, runner } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    tools: new ToolRegistry(
      createBuiltinTools({
        getSandbox: () => undefined,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
        listServices: () => [],
      }),
    ),
    keys,
    completer: {
      provider: "mock",
      model: "mock-model",
      chat: async () => ({ text: "Hello from personal assistant.", model: "mock-model", tokens: 8, cut: false }),
    },
    meter,
    getSandbox: () => undefined,
    is: (asker, who) => {
      if (who === "coordinator") return asker === ALICE;
      if (who === "resident") return asker === ALICE || asker === BOB || asker === CAROL;
      return true;
    },
    now: () => 20_000,
  });

  try {
    expect(provider.allows?.(BOB)).toBe(false);
    await expect(provider.call("roster-read", {}, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("start", { bot: "pol", ask: "Hi" }, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "deny" });
    updateVolatile(cfg.personalAllowlist, createVolatile(BOB));
    expect(provider.allows?.(BOB)).toBe(true);
    expect(provider.allows?.(CAROL)).toBe(false);
    const roster = await provider.call("roster-read", {}, { asker: BOB, to: CITY });
    expect(roster).toBeDefined();
    const started = await provider.call("start", { bot: "pol", ask: "Hi" }, { asker: BOB, to: CITY });
    await runner.drain();
    const done = await provider.call("get", { job: String(started.job) }, { asker: BOB, to: CITY });
    expect(done.state).toBe("done");
    expect(done.text).toBe("Hello from personal assistant.");
    await expect(provider.call("start", { owner: CITY, ask: "Run city task" }, { asker: BOB, to: CITY })).rejects.toMatchObject({
      word: "deny",
    });
    await expect(provider.call("publish-notice", { title: "Unauthorized", text: "Nope" }, { asker: BOB, to: CITY })).rejects.toMatchObject({
      word: "deny",
    });
    await expect(provider.call("pass-list", {}, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "deny" });
    updateVolatile(cfg.personalAllowlist, createVolatile(""));
    expect(provider.allows?.(BOB)).toBe(false);
    await expect(provider.call("roster-read", {}, { asker: BOB, to: CITY })).rejects.toMatchObject({ word: "deny" });
  } finally {
    await runner.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("zero-VM mode inlines small text attachments (M2), unlocks draw_illustration/transcribe_audio, serves Host public archive reads, and clarifies event approval fields (M3)", async () => {
  expect(needsComputer("draw_illustration")).toBe(false);
  expect(needsComputer("transcribe_audio")).toBe(false);
  expect(needsComputer("garden_design")).toBe(true);
  expect(needsComputer("event_materials")).toBe(true);
  const happening: Happening = {
    ref: `${ALICE}~workshop`,
    key: "workshop",
    host: ALICE,
    at: 100,
    standing: "on",
    joined: [],
    why: "",
    seen: [],
    body: {
      title: "Cloth Bag Workshop",
      place: "Studio A",
      start: 2_000,
      end: 3_000,
      about: "Upcycling shirts into bags",
      approve: true,
    },
  };
  const eventApi = publicEventCommands(async () => ({ at: 1_000, events: publicEventIndex([happening]) }));
  const listed = await eventApi.list.run({});
  expect(listed).toMatchObject({
    ok: true,
    data: {
      items: [{ id: `${ALICE}~workshop`, eventReviewStatus: "approved", rsvpApprovalRequired: true }],
    },
  });
  const shown = await eventApi.show.run({ event: `${ALICE}~workshop` });
  expect(shown).toMatchObject({
    ok: true,
    data: { id: `${ALICE}~workshop`, eventReviewStatus: "approved", rsvpApprovalRequired: true },
  });
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-zero-vm-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const root = new Context();
  const cfg = Config({});
  const keys = new KeyState("test-key");
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(cfg));
  const seenPrompts: string[] = [];

  try {
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "public-notes",
      { kind: "transcript", title: "Public Talk Transcript", text: "Public speaker notes here." },
      1_000,
    );
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "private-notes",
      { kind: "transcript", title: "Private Talk Transcript", text: "Top secret private transcript.", private: true },
      2_000,
    );

    const tools = new ToolRegistry(
      createBuiltinTools({
        storage,
        getSandbox: () => undefined,
        sandboxTimeoutMs: cfg.sandboxTimeoutMs,
        listServices: () => [],
      }),
    );
    const toolService = new AgentToolsService(root, tools, CITY);
    registerPublicReads(toolService, storage, CITY);
    const archiveCtx = {
      city: CITY,
      asker: BOB,
      owner: BOB,
      jobId: "archive-read-check",
      signal: new AbortController().signal,
      allowedPlugins: ["archive"],
      allowedTools: new Set(["apps", "describe", "call"]),
      hostReads: tools.publicReads(),
      is: () => true,
      computerAvailable: false,
    };
    const appsRes = asObject(await tools.get("apps")?.execute({}, archiveCtx));
    expect(JSON.stringify(appsRes)).toContain('"archive"');
    const archiveList = asObject(await tools.get("call")?.execute({ tool: "archive.list", arguments: {} }, archiveCtx));
    expect(archiveList).toMatchObject({
      ok: true,
      data: { total: 1, items: [{ key: "public-notes", title: "Public Talk Transcript" }] },
    });
    expect(JSON.stringify(archiveList)).not.toContain("private-notes");
    expect(JSON.stringify(archiveList)).not.toContain("Top secret");

    const archiveShowPrivate = asObject(
      await tools.get("call")?.execute({ tool: "archive.show", arguments: { item: "private-notes" } }, archiveCtx),
    );
    expect(archiveShowPrivate).toMatchObject({ ok: false, error: { code: "not_found" } });
    const { provider, runner } = agentProvider({
      config: cfg,
      city: CITY,
      store,
      storage,
      tools,
      keys,
      completer: {
        provider: "mock",
        model: "mock-model",
        chat: async (req) => {
          const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
          seenPrompts.push(lastUser);
          return { text: "Understood: 80 signed up, 18 attended, 0 finished.", model: "mock-model", tokens: 12, cut: false };
        },
      },
      meter,
      getSandbox: () => undefined,
      is: (asker) => asker === ALICE,
      now: () => 30_000,
    });

    try {
      const started = await provider.call(
        "start",
        {
          bot: "pol",
          ask: "Summarize this transcript",
          attachments: [
            {
              name: "zutalk.txt",
              mime: "text/plain",
              text: "00:01 80 signed up.\n00:05 Correction: 18 actually attended and 0 finished the bag.",
            },
          ],
        },
        { asker: ALICE, to: CITY },
      );
      await runner.drain();
      const done = await provider.call("get", { job: String(started.job) }, { asker: ALICE, to: CITY });
      expect(done.state).toBe("done");
      expect(seenPrompts[0]).toContain("zutalk.txt");
      expect(seenPrompts[0]).toContain("18 actually attended");
    } finally {
      await runner.dispose();
    }
  } finally {
    await root.fiber.dispose();
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("three-layer Archive privacy allows coordinators on event/city private items while protecting personal private items", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-agent-arc-3layer-"));
  const storage = new Storage(dir);
  const store = await AgentStore.open(agentDbPath(dir));
  const COORD = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
  const isCoord = (did: string) => did === COORD;
  try {
    await putRecord(storage, COORD, CITY, "ev/event", "ev-1", { title: "Cloth Bag Workshop", start: 1000, end: 2000 }, 1000);
    await putRecord(storage, COORD, CITY, "arc/channel", "city-col", { title: "City Collection", owner: CITY }, 1001);
    await putRecord(storage, ALICE, CITY, "arc/channel", "personal-col", { title: "Alice Private Notes", owner: ALICE }, 1002);

    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "personal-secret",
      { kind: "text", title: "Diary", text: "Personal only", private: true },
      1010,
    );
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "event-draft",
      { kind: "text", title: "Event Transcript", text: "Event draft", private: true, event: `${COORD}~ev-1` },
      1011,
    );
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/item",
      "connected-draft",
      { kind: "text", title: "City Draft", text: "Connected to city channel", private: true },
      1012,
    );
    await putRecord(storage, ALICE, CITY, "arc/connect", "c-city", { chan: `${COORD}~city-col`, to: `${ALICE}~connected-draft` }, 1013);
    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/connect",
      "c-personal",
      { chan: `${ALICE}~personal-col`, to: `${ALICE}~personal-secret` },
      1014,
    );
    await putRecord(storage, COORD, CITY, "arc/connect", "c-spoof", { chan: `${COORD}~city-col`, to: `${ALICE}~personal-secret` }, 1015);

    const tools = new ToolRegistry(
      createBuiltinTools({
        storage,
        store,
        getSandbox: () => undefined,
        sandboxTimeoutMs: 5_000,
        is: (asker, who) => (who === "coordinator" ? asker === COORD : asker === ALICE || asker === BOB || asker === COORD),
      }),
    );
    const getTool = tools.get("get_record");
    if (!getTool) throw new Error("missing get_record");

    const asCoord = { city: CITY, asker: COORD, owner: COORD, jobId: "j-coord", signal: new AbortController().signal };
    const asBob = { city: CITY, asker: BOB, owner: BOB, jobId: "j-bob", signal: new AbortController().signal };
    const asAlice = { city: CITY, asker: ALICE, owner: ALICE, jobId: "j-alice", signal: new AbortController().signal };

    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "personal-secret" }, asAlice)).toMatchObject({ found: true });
    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "personal-secret" }, asCoord)).toMatchObject({ found: false });
    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "personal-secret" }, asBob)).toMatchObject({ found: false });

    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "event-draft" }, asCoord)).toMatchObject({ found: true });
    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "event-draft" }, asBob)).toMatchObject({ found: false });

    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "connected-draft" }, asCoord)).toMatchObject({ found: true });
    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "connected-draft" }, asBob)).toMatchObject({ found: false });

    await putRecord(
      storage,
      ALICE,
      CITY,
      "arc/connect",
      "c-city-off",
      { chan: `${COORD}~city-col`, to: `${ALICE}~connected-draft`, off: true },
      1020,
    );
    const disconnectedScope = classifyStoredRecordScope(storage, {
      by: ALICE,
      type: "arc/item",
      key: "connected-draft",
      city: CITY,
      body: { kind: "text", title: "City Draft", private: true },
    });
    expect(canReadRecordScope(disconnectedScope, COORD, isCoord)).toBe(false);
    expect(await getTool.execute({ by: ALICE, type: "arc/item", key: "connected-draft" }, asCoord)).toMatchObject({ found: false });
  } finally {
    store.close();
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
