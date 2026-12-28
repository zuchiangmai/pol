import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type AssistantRoster, parseAssistantRoster } from "@pol/app-kit";
import { BotHistoryIndex, CollabStore, DemosServer, SqliteMarkdownMemoryStore } from "@pol/srv-demos";
import { afterEach, describe, expect, it } from "vitest";
import { DemosConnection } from "../../srv-demos/src/connection.ts";
import { obey, scripted } from "../../srv-demos/test/support.ts";
import { BotLists } from "../src/bot-lists.ts";
import { importLegacyHostAssets, LEGACY_HOST_IMPORT_MIGRATION } from "../src/legacy-import.ts";

const CITY = "did:zu:chiangmai11111111111111";
const OTHER_CITY = "did:zu:othercity22222222222222";
const OWNER = "did:zu:lo33333333333333333333333";
const GUEST = "did:zu:guest44444444444444444444";

const tempDirs: string[] = [];
const openedServers: DemosServer[] = [];

afterEach(async () => {
  for (const server of openedServers.splice(0).reverse()) {
    await server.close();
  }
  for (const dir of tempDirs.splice(0).reverse()) {
    try {
      chmodSync(join(dir, "host.sqlite"), 0o644);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeWorkspace(): { readonly root: string; readonly demosDir: string; readonly uiStatePath: string } {
  const root = mkdtempSync(join(tmpdir(), "legacy-import-test-"));
  tempDirs.push(root);
  const demosDir = join(root, "demos");
  return {
    root,
    demosDir,
    uiStatePath: join(demosDir, "ui-state.json"),
  };
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function createFullLegacyHostDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE records (
      cid TEXT PRIMARY KEY,
      body BLOB
    ) STRICT;
    CREATE TABLE agent_rosters (
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      revision TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (city, owner_did)
    ) STRICT;
    CREATE TABLE agent_bot_heads (
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      has_head INTEGER NOT NULL DEFAULT 1,
      memory_revision INTEGER NOT NULL DEFAULT 0,
      home_job_id TEXT,
      soul_text TEXT,
      latest_ckpt_job_id TEXT,
      latest_ckpt_seq INTEGER,
      latest_ckpt_bytes INTEGER,
      unread_count INTEGER NOT NULL DEFAULT 0,
      last_summary TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (city, owner_did, bot_id)
    ) STRICT;
    CREATE TABLE agent_memory_docs (
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      scope TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      markdown TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (city, owner_did, scope, bot_id)
    ) STRICT;
    CREATE TABLE agent_threads (
      id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      asker_did TEXT NOT NULL,
      payer_did TEXT NOT NULL,
      bot_id TEXT,
      dispatch_kind TEXT,
      parent_job_id TEXT,
      state TEXT NOT NULL,
      ask TEXT NOT NULL,
      text TEXT,
      stop_reason TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}'
    ) STRICT;
    CREATE TABLE agent_routines (
      id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      owner_did TEXT NOT NULL,
      asker_did TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      schedule TEXT
    ) STRICT;
  `);
  return db;
}

describe("importLegacyHostAssets", () => {
  it("skips without creating demos.sqlite when neither host.sqlite nor ui rosters exist, then imports once host.sqlite appears", () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const lists = new BotLists(uiStatePath);

    const skipped = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(skipped).toEqual({
      status: "skipped_no_sources",
      migration: LEGACY_HOST_IMPORT_MIGRATION,
      botsImported: 0,
      rostersMerged: 0,
      memoryDocsImported: 0,
      threadsImported: 0,
      messagesImported: 0,
      historyEntriesIndexed: 0,
      warnings: [],
    });
    expect(existsSync(join(demosDir, "demos.sqlite"))).toBe(false);

    const hostDb = createFullLegacyHostDb(join(root, "host.sqlite"));
    hostDb
      .prepare("INSERT INTO agent_bot_heads (city, owner_did, bot_id, soul_text, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(CITY, OWNER, "garden", "Curate creator sites", 1_700_000_100_000);
    hostDb.close();

    const imported = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(imported.status).toBe("completed");
    expect(imported.botsImported).toBe(1);
    expect(existsSync(join(demosDir, "demos.sqlite"))).toBe(true);
  });

  it("imports bots from demos/ui-state.json when host.sqlite has no agent_* tables", () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const hostDb = new DatabaseSync(join(root, "host.sqlite"));
    hostDb.exec("CREATE TABLE records (cid TEXT PRIMARY KEY) STRICT;");
    hostDb.close();

    const uiRoster: AssistantRoster = {
      bots: [
        { id: "pol", name: "主助手", icon: "sparkles", prompt: "Always reply concisely.", removed: false, updatedAt: 1_700_000_001_000 },
        { id: "content-ops", name: "内容运营", icon: "pen", prompt: "Write event recaps.", removed: false, updatedAt: 1_700_000_002_000 },
        { id: "retired", name: "Retired", icon: "trash", prompt: "Should not import", removed: true, updatedAt: 1_700_000_003_000 },
      ],
      main: "pol",
      groups: {},
    };
    const lists = new BotLists(uiStatePath);
    lists.change({ rosters: { [OWNER]: { revision: "rev-ui-1", state: JSON.stringify(uiRoster) } } });

    const report = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(report.status).toBe("completed");
    expect(report.botsImported).toBe(2);
    expect(report.rostersMerged).toBe(0);
    expect(report.warnings).toEqual([]);

    const demosDb = new DemosConnection(join(demosDir, "demos.sqlite"), { readOnly: true });
    try {
      const collab = new CollabStore(demosDb);
      expect(collab.getBot(OWNER, "demos")?.displayName).toBe("主助手");
      expect(collab.getBot(OWNER, "demos")?.soul).toBe("Always reply concisely.");
      expect(collab.getBot(OWNER, "content-ops")?.displayName).toBe("内容运营");
      expect(collab.getBot(OWNER, "retired")).toBeUndefined();
    } finally {
      demosDb.close();
    }
  });

  it("reads host.sqlite strictly read-only, maps rosters/bots/memory/threads/history, skips agent_routines, and isolates city", () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const hostPath = join(root, "host.sqlite");
    const hostDb = createFullLegacyHostDb(hostPath);

    const existingUiRoster: AssistantRoster = {
      bots: [
        {
          id: "content-ops",
          name: "内容运营（现行）",
          icon: "pen",
          prompt: "Keep my newer prompt",
          removed: false,
          updatedAt: 1_700_000_500_000,
        },
      ],
      main: "demos",
      groups: { g1: "Editorial" },
    };
    const lists = new BotLists(uiStatePath);
    lists.change({ rosters: { [OWNER]: { revision: "rev-current", state: JSON.stringify(existingUiRoster) } } });

    const legacyOwnerRoster: AssistantRoster = {
      bots: [
        { id: "pol", name: "主助手", icon: "sparkles", prompt: "Legacy pol soul", removed: false, updatedAt: 1_700_000_100_000 },
        { id: "content-ops", name: "内容运营（旧）", icon: "pen", prompt: "Older prompt", removed: false, updatedAt: 1_700_000_101_000 },
        { id: "garden", name: "Garden", icon: "leaf", prompt: "", removed: false, updatedAt: 1_700_000_102_000 },
        { id: "events", name: "活动", icon: "calendar", prompt: "Track Chiang Mai events", removed: false, updatedAt: 1_700_000_103_000 },
        { id: "deleted-bot", name: "已删", icon: "x", prompt: "Gone", removed: true, updatedAt: 1_700_000_104_000 },
      ],
      main: "pol",
      groups: { g1: "OldEditorial", g2: "Community" },
    };
    const legacyCityAgents = [
      { id: "city-recap", name: "Recap Agent", duty: "Publish city recaps", status: "active", revision: 2 },
      { id: "custom-city", name: "Chiang Mai Guide", duty: "Answer visitor questions", status: "active", revision: 1 },
      { id: "revoked-city", name: "Old Agent", duty: "Retired", status: "revoked", revision: 3 },
    ];
    hostDb
      .prepare("INSERT INTO agent_rosters (city, owner_did, revision, state) VALUES (?, ?, ?, ?)")
      .run(CITY, OWNER, "rev-host-1", JSON.stringify(legacyOwnerRoster));
    hostDb
      .prepare("INSERT INTO agent_rosters (city, owner_did, revision, state) VALUES (?, ?, ?, ?)")
      .run(CITY, CITY, "rev-city-1", JSON.stringify(legacyCityAgents));
    hostDb.prepare("INSERT INTO agent_rosters (city, owner_did, revision, state) VALUES (?, ?, ?, ?)").run(
      OTHER_CITY,
      OWNER,
      "rev-other",
      JSON.stringify({
        bots: [{ id: "foreign", name: "Foreign", icon: "x", prompt: "No", removed: false, updatedAt: 1 }],
        main: "demos",
        groups: {},
      }),
    );

    hostDb
      .prepare(
        "INSERT INTO agent_bot_heads (city, owner_did, bot_id, home_job_id, soul_text, last_summary, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(CITY, OWNER, "garden", "job-head-summary", "Garden soul from head", "Summary recovered from bot head", 1_700_000_200_000);
    hostDb
      .prepare(
        "INSERT INTO agent_bot_heads (city, owner_did, bot_id, home_job_id, soul_text, last_summary, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(CITY, OWNER, "deleted-bot", null, "Should stay deleted", null, 1_700_000_201_000);
    hostDb
      .prepare(
        "INSERT INTO agent_bot_heads (city, owner_did, bot_id, home_job_id, soul_text, last_summary, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(OTHER_CITY, OWNER, "foreign-head", null, "Other city", null, 1_700_000_202_000);

    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        CITY,
        OWNER,
        "user",
        "__shared__",
        [
          "# SHARED_MEMORY.md",
          "## Preferences",
          "- Prefer concise Chinese replies (saved 2026-04-01)",
          "- Chiang Mai pop-up venue note (saved 2020-01-01, ends 2020-02-01)",
          "- Leaked token: sk-1234567890abcdefghijklmnop",
        ].join("\n"),
        3,
        1_700_000_300_000,
      );
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(CITY, OWNER, "bot", "pol", "# MEMORY.md\n- Remember Pol migration note (saved 2026-04-02)\n", 2, 1_700_000_301_000);
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(CITY, OWNER, "bot", "content-ops", "# MEMORY.md\n(No saved memories yet.)\n", 1, 1_700_000_302_000);
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(CITY, CITY, "city", "city-recap", "- Always keep original speaker quotes (saved 2026-04-03)\n", 1, 1_700_000_303_000);

    const insertThread = hostDb.prepare(
      `INSERT INTO agent_threads (id, city, owner_did, asker_did, payer_did, bot_id, dispatch_kind, parent_job_id, state, ask, text, stop_reason, error, created_at, updated_at, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertThread.run(
      "job-direct",
      CITY,
      OWNER,
      OWNER,
      OWNER,
      "content-ops",
      null,
      null,
      "done",
      "写一篇清迈 Recap 稿件",
      "已完成中英泰三语 Recap 初稿。",
      null,
      null,
      1_700_001_000_000,
      1_700_001_050_000,
      JSON.stringify({
        turnInputs: [
          { seq: 1, kind: "user", text: "写一篇清迈 Recap 稿件", at: 1_700_001_000_000 },
          { seq: 2, kind: "user", text: "补充 12 张幻灯片与现场照片说明", at: 1_700_001_020_000 },
        ],
      }),
    );
    insertThread.run(
      "job-latest-reply",
      CITY,
      OWNER,
      OWNER,
      OWNER,
      "pol",
      null,
      null,
      "running",
      "Check schedule",
      null,
      null,
      null,
      1_700_002_000_000,
      1_700_002_030_000,
      JSON.stringify({
        turnInputs: [{ seq: 1, kind: "user", text: "Check schedule", at: 1_700_002_000_000 }],
        latestReply: "Latest reply from meta",
      }),
    );
    insertThread.run(
      "job-checkpoint",
      CITY,
      OWNER,
      GUEST,
      OWNER,
      null,
      "evidence",
      null,
      "stopped",
      "Inspect deck",
      null,
      "user_stopped",
      null,
      1_700_003_000_000,
      1_700_003_040_000,
      JSON.stringify({
        dispatch: { kind: "evidence", agentId: "events", room: false },
        checkpointStates: [
          { seq: 1, state: { plan: [], deliverables: [], text: "Older checkpoint", workspaceArchive: false } },
          { seq: 2, state: { plan: [], deliverables: [], text: "Final checkpoint summary", workspaceArchive: false } },
        ],
      }),
    );
    insertThread.run(
      "job-head-summary",
      CITY,
      OWNER,
      OWNER,
      OWNER,
      "garden",
      null,
      null,
      "done",
      "Update garden site",
      null,
      null,
      null,
      1_700_004_000_000,
      1_700_004_010_000,
      "{}",
    );
    insertThread.run(
      "job-error-fallback",
      CITY,
      OWNER,
      OWNER,
      OWNER,
      "events",
      null,
      null,
      "failed",
      "Sync calendar",
      null,
      "turn_limit",
      "Upstream timeout while syncing",
      1_700_005_000_000,
      1_700_005_020_000,
      "{broken-json",
    );
    insertThread.run(
      "job-stop-fallback",
      CITY,
      OWNER,
      OWNER,
      OWNER,
      "events",
      null,
      null,
      "stopped",
      "Cancel export",
      null,
      "cancelled_by_owner",
      null,
      1_700_006_000_000,
      1_700_006_020_000,
      "{}",
    );
    insertThread.run(
      "job-other-city",
      OTHER_CITY,
      OWNER,
      OWNER,
      OWNER,
      "pol",
      null,
      null,
      "done",
      "Foreign city ask",
      "Foreign city answer",
      null,
      null,
      1_700_007_000_000,
      1_700_007_010_000,
      "{}",
    );

    hostDb
      .prepare(
        "INSERT INTO agent_routines (id, city, owner_did, asker_did, bot_id, name, prompt, enabled, schedule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run("rt-1", CITY, OWNER, OWNER, "content-ops", "Daily Digest", "Run daily", 1, "0 9 * * *");
    hostDb.close();

    chmodSync(hostPath, 0o444);
    const beforeHash = sha256File(hostPath);
    const warned: string[] = [];

    const report = importLegacyHostAssets({
      city: CITY,
      storageRoot: root,
      demosDir,
      lists,
      onWarn: (msg) => warned.push(msg),
    });

    expect(sha256File(hostPath)).toBe(beforeHash);
    expect(report.status).toBe("completed");
    expect(report.rostersMerged).toBe(2);
    expect(report.botsImported).toBe(6);
    expect(report.memoryDocsImported).toBe(4);
    expect(report.threadsImported).toBe(6);
    expect(report.messagesImported).toBe(13);
    expect(report.historyEntriesIndexed).toBe(13);
    expect(warned.length).toBe(2);
    expect(report.warnings.some((w) => w.includes("credential"))).toBe(true);
    expect(report.warnings.some((w) => w.includes("job-error-fallback"))).toBe(true);
    expect(report.warnings.join("\n")).not.toContain("sk-1234567890");

    const mergedOwnerRoster = parseAssistantRoster(lists.current.rosters[OWNER]?.state ?? "");
    expect(mergedOwnerRoster).toBeDefined();
    expect(mergedOwnerRoster?.bots.find((b) => b.id === "content-ops")?.name).toBe("内容运营（现行）");
    expect(mergedOwnerRoster?.bots.find((b) => b.id === "content-ops")?.prompt).toBe("Keep my newer prompt");
    expect(mergedOwnerRoster?.bots.find((b) => b.id === "demos")?.name).toBe("主助手");
    expect(mergedOwnerRoster?.bots.find((b) => b.id === "garden")?.name).toBe("Garden");
    expect(mergedOwnerRoster?.bots.find((b) => b.id === "events")?.name).toBe("活动");
    expect(mergedOwnerRoster?.groups).toEqual({ g1: "Editorial", g2: "Community" });
    expect(lists.current.cityAgents?.map((a) => a.id)).toEqual(["city-recap", "custom-city", "revoked-city"]);

    const demosDb = new DemosConnection(join(demosDir, "demos.sqlite"), { readOnly: true });
    try {
      const collab = new CollabStore(demosDb);
      const memory = new SqliteMarkdownMemoryStore(demosDb);
      const history = new BotHistoryIndex(demosDb);

      expect(collab.getBot(OWNER, "content-ops")?.soul).toBe("Keep my newer prompt");
      expect(collab.getBot(OWNER, "garden")?.displayName).toBe("Garden");
      expect(collab.getBot(OWNER, "garden")?.soul).toBe("Garden soul from head");
      expect(collab.getBot(OWNER, "demos")?.displayName).toBe("主助手");
      expect(collab.getBot(OWNER, "events")?.displayName).toBe("活动");
      expect(collab.getBot(OWNER, "deleted-bot")).toBeUndefined();
      expect(collab.getBot(OWNER, "foreign-head")).toBeUndefined();
      expect(collab.getBot(CITY, "city-recap")?.botOnly).toBe(true);
      expect(collab.getBot(CITY, "revoked-city")).toBeUndefined();

      const userMem = memory.readDoc(OWNER, "user", "__shared__", "MEMORY.md");
      const userArc = memory.readDoc(OWNER, "user", "__shared__", "ARCHIVE.md");
      expect(userMem?.content).toContain("Preferences: Prefer concise Chinese replies");
      expect(userMem?.content).not.toContain("sk-1234567890");
      expect(userMem?.content).not.toContain("2020-02-01");
      expect(userArc?.content).toContain("Chiang Mai pop-up venue note");
      expect(memory.readDoc(OWNER, "bot", "demos", "MEMORY.md")?.content).toContain("Remember Pol migration note");
      expect(memory.readDoc(OWNER, "bot", "content-ops", "MEMORY.md")).toBeUndefined();
      expect(memory.readDoc(CITY, "bot", "city-recap", "MEMORY.md")?.content).toContain("Always keep original speaker quotes");

      expect(collab.getThread("job-other-city")).toBeUndefined();
      const direct = collab.getThread("job-direct");
      expect(direct?.isHome).toBe(false);
      expect(direct?.state).toBe("idle");
      expect(direct?.tokens).toBe(0);
      expect(direct?.createdAt).toBe(1_700_001_000_000);
      expect(direct?.updatedAt).toBe(1_700_001_050_000);
      const directMsgs = collab.listMessages("job-direct").messages;
      expect(directMsgs.map((m) => m.requestId)).toEqual(["legacy:job-direct:u1", "legacy:job-direct:u2", "legacy:job-direct:a1"]);

      const latestReplyMsgs = collab.listMessages("job-latest-reply").messages;
      expect(latestReplyMsgs.map((m) => m.requestId)).toEqual(["legacy:job-latest-reply:u1", "legacy:job-latest-reply:a1"]);
      expect(collab.getThread("job-latest-reply")?.botId).toBe("demos");
      expect(collab.getThread("job-latest-reply")?.state).toBe("idle");
      expect(latestReplyMsgs[1]?.blocks).toEqual([{ kind: "text", text: "Latest reply from meta" }]);

      const checkpointThread = collab.getThread("job-checkpoint");
      expect(checkpointThread?.botId).toBe("events");
      expect(checkpointThread?.state).toBe("stopped");
      expect(collab.listMessages("job-checkpoint").messages[1]?.blocks).toEqual([{ kind: "text", text: "Final checkpoint summary" }]);

      expect(collab.listMessages("job-head-summary").messages[1]?.blocks).toEqual([
        { kind: "text", text: "Summary recovered from bot head" },
      ]);
      expect(collab.listMessages("job-error-fallback").messages[1]?.blocks).toEqual([
        { kind: "text", text: "Upstream timeout while syncing" },
      ]);
      expect(collab.listMessages("job-stop-fallback").messages[1]?.blocks).toEqual([{ kind: "text", text: "cancelled_by_owner" }]);

      const hits = history.search({ ownerId: OWNER, botId: "content-ops", query: "清迈 Recap" });
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits[0]?.threadId).toBe("job-direct");
      expect(hits[0]?.conversationId).toBeLessThan(0);

      const routineTable = demosDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'demos_routines'").get();
      expect(routineTable).toBeUndefined();
    } finally {
      demosDb.close();
    }
  });

  it("is idempotent via demos_migrations and never overwrites existing bots, memory, or threads even if forced to re-run", () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const hostPath = join(root, "host.sqlite");
    const hostDb = createFullLegacyHostDb(hostPath);
    hostDb
      .prepare("INSERT INTO agent_bot_heads (city, owner_did, bot_id, soul_text, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(CITY, OWNER, "content-ops", "Legacy soul that must not overwrite", 1_700_000_000_000);
    hostDb
      .prepare("INSERT INTO agent_bot_heads (city, owner_did, bot_id, soul_text, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(CITY, OWNER, "stub-bot", "Backfilled soul for empty stub", 1_700_000_000_000);
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        CITY,
        OWNER,
        "bot",
        "content-ops",
        "- Legacy bot memory\n- Expired legacy (saved 2020-01-01, ends 2020-01-05)\n",
        1,
        1_700_000_000_000,
      );
    hostDb
      .prepare(
        `INSERT INTO agent_threads (id, city, owner_did, asker_did, payer_did, bot_id, state, ask, text, created_at, updated_at, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "thr-existing",
        CITY,
        OWNER,
        OWNER,
        OWNER,
        "content-ops",
        "done",
        "Legacy ask",
        "Legacy reply",
        1_700_000_001_000,
        1_700_000_002_000,
        "{}",
      );
    hostDb
      .prepare(
        `INSERT INTO agent_threads (id, city, owner_did, asker_did, payer_did, bot_id, state, ask, text, created_at, updated_at, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "thr-new",
        CITY,
        OWNER,
        OWNER,
        OWNER,
        "content-ops",
        "done",
        "New legacy ask",
        "New legacy reply",
        1_700_000_003_000,
        1_700_000_004_000,
        "{}",
      );
    hostDb.close();

    mkdirSync(demosDir, { recursive: true });
    const seedDemos = new DemosConnection(join(demosDir, "demos.sqlite"));
    const seedCollab = new CollabStore(seedDemos);
    const seedMemory = new SqliteMarkdownMemoryStore(seedDemos);
    seedCollab.ensureBot({ ownerId: OWNER, botId: "content-ops", displayName: "Custom Name", soul: "Custom existing soul" });
    seedCollab.ensureBot({ ownerId: OWNER, botId: "stub-bot" });
    seedMemory.commitDoc({
      ownerId: OWNER,
      scope: "bot",
      botId: "content-ops",
      path: "MEMORY.md",
      content: "- Existing live memory\n",
      actorId: OWNER,
    });
    seedMemory.commitDoc({
      ownerId: OWNER,
      scope: "bot",
      botId: "content-ops",
      path: "ARCHIVE.md",
      content: "- Existing archive\n",
      actorId: OWNER,
    });
    seedCollab.createThread({ threadId: "thr-existing", ownerId: OWNER, botId: "content-ops", title: "Existing Title" });
    seedCollab.appendMessage({
      threadId: "thr-existing",
      role: "user",
      authorId: OWNER,
      requestId: "req-live-1",
      blocks: [{ kind: "text", text: "Live message must stay" }],
    });
    seedDemos.close();

    const lists = new BotLists(uiStatePath);
    const first = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(first.status).toBe("completed");
    expect(first.botsImported).toBe(1);
    expect(first.memoryDocsImported).toBe(0);
    expect(first.threadsImported).toBe(1);
    expect(first.messagesImported).toBe(2);

    const second = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(second.status).toBe("already_migrated");
    expect(second.botsImported).toBe(0);
    expect(second.threadsImported).toBe(0);

    const resetDb = new DatabaseSync(join(demosDir, "demos.sqlite"));
    resetDb.prepare("DELETE FROM demos_migrations WHERE name = ?").run(LEGACY_HOST_IMPORT_MIGRATION);
    resetDb.close();

    const forced = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(forced.status).toBe("completed");
    expect(forced.botsImported).toBe(0);
    expect(forced.rostersMerged).toBe(0);
    expect(forced.memoryDocsImported).toBe(0);
    expect(forced.threadsImported).toBe(0);
    expect(forced.messagesImported).toBe(0);
    expect(forced.historyEntriesIndexed).toBe(0);

    const verifyDb = new DemosConnection(join(demosDir, "demos.sqlite"), { readOnly: true });
    try {
      const collab = new CollabStore(verifyDb);
      const memory = new SqliteMarkdownMemoryStore(verifyDb);
      expect(collab.getBot(OWNER, "content-ops")?.displayName).toBe("Custom Name");
      expect(collab.getBot(OWNER, "content-ops")?.soul).toBe("Custom existing soul");
      expect(collab.getBot(OWNER, "stub-bot")?.soul).toBe("Backfilled soul for empty stub");
      expect(memory.readDoc(OWNER, "bot", "content-ops", "MEMORY.md")?.content).toBe("- Existing live memory\n");
      expect(memory.readDoc(OWNER, "bot", "content-ops", "ARCHIVE.md")?.content).toBe("- Existing archive\n");
      expect(collab.listMessages("thr-existing").messages).toHaveLength(1);
      expect(collab.listMessages("thr-existing").messages[0]?.blocks).toEqual([{ kind: "text", text: "Live message must stay" }]);
      expect(collab.listMessages("thr-new").messages).toHaveLength(2);
    } finally {
      verifyDb.close();
    }
  });

  it("handles missing optional columns and retries cleanly after a failed import without writing demos_migrations", () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const hostPath = join(root, "host.sqlite");
    const lists = new BotLists(uiStatePath);

    writeFileSync(hostPath, "not-a-valid-sqlite-database");
    const failed = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(failed.status).toBe("failed");
    expect(failed.warnings.length).toBeGreaterThan(0);

    const checkMig = new DatabaseSync(join(demosDir, "demos.sqlite"), { readOnly: true });
    expect(checkMig.prepare("SELECT 1 FROM demos_migrations WHERE name = ?").get(LEGACY_HOST_IMPORT_MIGRATION)).toBeUndefined();
    checkMig.close();

    rmSync(hostPath);
    const minimalHost = new DatabaseSync(hostPath);
    minimalHost.exec(`
      CREATE TABLE agent_threads (
        id TEXT PRIMARY KEY,
        city TEXT NOT NULL,
        owner_did TEXT NOT NULL,
        ask TEXT NOT NULL
      ) STRICT;
    `);
    minimalHost
      .prepare("INSERT INTO agent_threads (id, city, owner_did, ask) VALUES (?, ?, ?, ?)")
      .run("min-1", CITY, OWNER, "Minimal ask");
    minimalHost.close();

    const retried = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(retried.status).toBe("completed");
    expect(retried.threadsImported).toBe(1);
    expect(retried.messagesImported).toBe(1);
    expect(retried.historyEntriesIndexed).toBe(1);
  });

  it("end-to-end local simulation: imports realistic legacy assets before DemosServer.open with zero conflict and live runtime continuity", async () => {
    const { root, demosDir, uiStatePath } = makeWorkspace();
    const hostPath = join(root, "host.sqlite");
    const hostDb = createFullLegacyHostDb(hostPath);

    const roster: AssistantRoster = {
      bots: [
        {
          id: "pol",
          name: "Pol 助手",
          icon: "sparkles",
          prompt: "Primary personal assistant",
          removed: false,
          updatedAt: 1_740_000_001_000,
        },
        {
          id: "content-ops",
          name: "内容运营",
          icon: "pen",
          prompt: "Chiang Mai trilingual recap editor",
          removed: false,
          updatedAt: 1_740_000_002_000,
        },
        { id: "garden", name: "Garden", icon: "leaf", prompt: "Personal site builder", removed: false, updatedAt: 1_740_000_003_000 },
        { id: "events", name: "活动", icon: "calendar", prompt: "Event organizer", removed: false, updatedAt: 1_740_000_004_000 },
      ],
      main: "pol",
      groups: { ops: "Editorial" },
    };
    hostDb
      .prepare("INSERT INTO agent_rosters (city, owner_did, revision, state) VALUES (?, ?, ?, ?)")
      .run(CITY, OWNER, "sim-rev-1", JSON.stringify(roster));
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        CITY,
        OWNER,
        "user",
        "__shared__",
        "- Address user as Lo in docs (saved 2026-04-01)\n- Old March event checklist (saved 2025-03-01, ends 2025-03-10)\n",
        2,
        1_740_000_100_000,
      );
    hostDb
      .prepare(
        "INSERT INTO agent_memory_docs (city, owner_did, scope, bot_id, markdown, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        CITY,
        OWNER,
        "bot",
        "content-ops",
        "- Always publish zh-Hans, en, th under the same work ID (saved 2026-04-10)\n",
        1,
        1_740_000_110_000,
      );

    const insertThread = hostDb.prepare(
      `INSERT INTO agent_threads (id, city, owner_did, asker_did, payer_did, bot_id, state, ask, text, created_at, updated_at, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const baseAt = 1_740_100_000_000;
    for (let i = 1; i <= 25; i++) {
      const botId = i % 3 === 0 ? "garden" : i % 2 === 0 ? "events" : "content-ops";
      const ask = i === 1 ? "整理清迈大会 slide deck 与 22 张现场照片 Recap" : `历史会话 ${i} 关于社区活动`;
      const reply = i === 1 ? "已核对 12 张幻灯片与中英泰三语封面图。" : `历史回复 ${i}`;
      insertThread.run(
        `sim-thread-${i}`,
        CITY,
        OWNER,
        OWNER,
        OWNER,
        botId,
        i === 25 ? "stopped" : "done",
        ask,
        reply,
        baseAt + i * 10_000,
        baseAt + i * 10_000 + 5_000,
        "{}",
      );
    }
    hostDb
      .prepare(
        "INSERT INTO agent_routines (id, city, owner_did, asker_did, bot_id, name, prompt, enabled, schedule) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run("sim-cron-1", CITY, OWNER, OWNER, "content-ops", "Old Cron", "Should not trigger", 1, "* * * * *");
    hostDb.close();

    chmodSync(hostPath, 0o444);
    const hostHashBefore = sha256File(hostPath);
    const lists = new BotLists(uiStatePath);

    const report = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(report.status).toBe("completed");
    expect(report.threadsImported).toBe(25);
    expect(report.messagesImported).toBe(50);
    expect(report.historyEntriesIndexed).toBe(50);
    expect(sha256File(hostPath)).toBe(hostHashBefore);

    const demos = await DemosServer.open({
      dataDir: demosDir,
      ...scripted(obey),
    });
    openedServers.push(demos);

    const bots = demos.bots.list({ ownerId: OWNER });
    const botIds = new Set(bots.map((b) => b.botId));
    expect(botIds.has("demos")).toBe(true);
    expect(botIds.has("content-ops")).toBe(true);
    expect(botIds.has("garden")).toBe(true);
    expect(botIds.has("events")).toBe(true);
    expect(demos.bots.get({ ownerId: OWNER, botId: "content-ops" }).soul).toBe("Chiang Mai trilingual recap editor");

    const threads = await demos.threads.list({ ownerId: OWNER, limit: 50 });
    expect(threads).toHaveLength(25);
    const firstThread = threads.find((t) => t.threadId === "sim-thread-1");
    expect(firstThread?.updatedAt).toBe(baseAt + 15_000);
    expect(firstThread?.isHome).toBe(false);
    expect(firstThread?.state).toBe("idle");
    const stoppedThread = threads.find((t) => t.threadId === "sim-thread-25");
    expect(stoppedThread?.state).toBe("stopped");
    expect(stoppedThread?.updatedAt).toBe(baseAt + 255_000);

    const detail = await demos.threads.get({ threadId: "sim-thread-1" });
    expect(detail.messages).toHaveLength(2);
    expect(detail.messages[0]?.blocks).toEqual([{ kind: "text", text: "整理清迈大会 slide deck 与 22 张现场照片 Recap" }]);
    expect(detail.messages[1]?.blocks).toEqual([{ kind: "text", text: "已核对 12 张幻灯片与中英泰三语封面图。" }]);

    const cjkHits = demos.engine.history.search({ ownerId: OWNER, botId: "content-ops", query: "清迈大会" });
    expect(cjkHits.length).toBeGreaterThanOrEqual(1);
    expect(cjkHits[0]?.threadId).toBe("sim-thread-1");
    const enHits = demos.engine.history.search({ ownerId: OWNER, botId: "content-ops", query: "slide deck" });
    expect(enHits.length).toBeGreaterThanOrEqual(1);
    const firstEnHit = enHits[0];
    if (!firstEnHit) throw new Error("Expected at least one English history hit");
    const around = demos.engine.history.search({
      ownerId: OWNER,
      botId: "content-ops",
      aroundConversationId: firstEnHit.conversationId,
      aroundEntryId: firstEnHit.entryId,
      aroundSpan: 2,
    });
    expect(around).toHaveLength(2);

    const activeMemories = demos.memory.list({ ownerId: OWNER, botId: "content-ops" });
    expect(activeMemories.some((m) => m.text.includes("same work ID"))).toBe(true);
    expect(activeMemories.some((m) => m.text.includes("Address user as Lo"))).toBe(true);
    const archivedRecall = demos.engine.memory.recall({ ownerId: OWNER, botId: "content-ops", query: "March", past: true });
    expect(archivedRecall).toContain("ARCHIVE.md");
    expect(archivedRecall).toContain("Old March event checklist");

    expect(demos.routines.list({ ownerId: OWNER })).toEqual([]);

    const liveSent = await demos.threads.send({
      ownerId: OWNER,
      askerId: OWNER,
      botId: "content-ops",
      useHomeThread: true,
      text: "Check migrated history",
    });
    expect(liveSent.threadId).not.toBe("sim-thread-1");
    const afterThreads = await demos.threads.list({ ownerId: OWNER, limit: 50 });
    expect(afterThreads).toHaveLength(26);
    expect(afterThreads.find((t) => t.threadId === liveSent.threadId)?.isHome).toBe(true);
    expect(afterThreads.find((t) => t.threadId === "sim-thread-1")?.updatedAt).toBe(baseAt + 15_000);

    await demos.close();
    openedServers.pop();

    const rerun = importLegacyHostAssets({ city: CITY, storageRoot: root, demosDir, lists });
    expect(rerun.status).toBe("already_migrated");
  });
});
