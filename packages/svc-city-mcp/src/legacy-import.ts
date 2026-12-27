import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type AssistantRoster, parseAssistantRoster } from "@pol/app-kit";
import { BotHistoryIndex, CollabStore, looksLikeCredential, SqliteMarkdownMemoryStore } from "@pol/srv-demos";
import type { BotLists, CityAgentEntry } from "./bot-lists.ts";

export const LEGACY_HOST_IMPORT_MIGRATION = "legacy_host_sqlite_import_v1";

interface LegacyImportOptions {
  readonly city: string;
  readonly storageRoot: string;
  readonly demosDir: string;
  readonly lists: BotLists;
  readonly onWarn?: (message: string, error?: unknown) => void;
}

interface LegacyImportReport {
  readonly status: "completed" | "already_migrated" | "skipped_no_sources" | "failed";
  readonly migration: string;
  readonly botsImported: number;
  readonly rostersMerged: number;
  readonly memoryDocsImported: number;
  readonly threadsImported: number;
  readonly messagesImported: number;
  readonly historyEntriesIndexed: number;
  readonly warnings: readonly string[];
}

interface BotCandidate {
  displayName?: string;
  soul?: string;
  botOnly: boolean;
  updatedAt?: number;
}

interface LegacyRosterRow {
  readonly owner_did: unknown;
  readonly revision?: unknown;
  readonly state: unknown;
}

interface LegacyBotHeadRow {
  readonly owner_did: unknown;
  readonly bot_id: unknown;
  readonly home_job_id?: unknown;
  readonly soul_text?: unknown;
  readonly last_summary?: unknown;
  readonly updated_at?: unknown;
}

interface LegacyMemoryDocRow {
  readonly owner_did: unknown;
  readonly scope: unknown;
  readonly bot_id: unknown;
  readonly markdown: unknown;
  readonly updated_at?: unknown;
}

interface LegacyThreadRow {
  readonly id: unknown;
  readonly owner_did: unknown;
  readonly asker_did?: unknown;
  readonly bot_id?: unknown;
  readonly dispatch_kind?: unknown;
  readonly parent_job_id?: unknown;
  readonly state?: unknown;
  readonly ask?: unknown;
  readonly text?: unknown;
  readonly stop_reason?: unknown;
  readonly error?: unknown;
  readonly created_at?: unknown;
  readonly updated_at?: unknown;
  readonly meta_json?: unknown;
}

type SqliteRow = Readonly<Record<string, unknown>>;

function toLegacyRosterRow(row: SqliteRow): LegacyRosterRow {
  return {
    owner_did: row.owner_did,
    revision: row.revision,
    state: row.state,
  };
}

function toLegacyBotHeadRow(row: SqliteRow): LegacyBotHeadRow {
  return {
    owner_did: row.owner_did,
    bot_id: row.bot_id,
    home_job_id: row.home_job_id,
    soul_text: row.soul_text,
    last_summary: row.last_summary,
    updated_at: row.updated_at,
  };
}

function toLegacyMemoryDocRow(row: SqliteRow): LegacyMemoryDocRow {
  return {
    owner_did: row.owner_did,
    scope: row.scope,
    bot_id: row.bot_id,
    markdown: row.markdown,
    updated_at: row.updated_at,
  };
}

function toLegacyThreadRow(row: SqliteRow): LegacyThreadRow {
  return {
    id: row.id,
    owner_did: row.owner_did,
    asker_did: row.asker_did,
    bot_id: row.bot_id,
    dispatch_kind: row.dispatch_kind,
    parent_job_id: row.parent_job_id,
    state: row.state,
    ask: row.ask,
    text: row.text,
    stop_reason: row.stop_reason,
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
    meta_json: row.meta_json,
  };
}

const MEMORY_STAMP_RE = /\(saved (\d{4}-\d{2}-\d{2})(?:, ends (.+))?\)$/;
const EMPTY_MEMORY_HEADING_RE = /^#\s+(?:(?:SHARED_)?MEMORY(?:\.md)?|(?:Bot|Shared) Memory)\s*$/i;
const BOT_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const CITY_AGENT_STATUSES = new Set<unknown>(["active", "paused", "revoked"]);

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function finiteInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

function normalizeBotId(raw: unknown): string {
  const trimmed = nonEmptyString(raw);
  if (!trimmed || trimmed === "pol") return "demos";
  return trimmed;
}

function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

function memoryEndDate(line: string): string | null {
  const end = MEMORY_STAMP_RE.exec(line.trimEnd())?.[2];
  return end && isIsoDate(end) ? end : null;
}

function latestEndedDate(now: Date): string {
  return new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10);
}

function legacyConversationId(threadId: string): number {
  const digest = createHash("sha256").update(threadId, "utf8").digest();
  const u31 = digest.readUInt32BE(0) & 0x7fffffff;
  return -(u31 || 1);
}

function tableColumns(db: DatabaseSync, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: unknown }[];
  const cols = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string") cols.add(row.name);
  }
  return cols;
}

function selectColumn(cols: ReadonlySet<string>, col: string): string {
  return cols.has(col) ? col : `NULL AS ${col}`;
}

function normalizeRoster(parsed: AssistantRoster): AssistantRoster {
  const byId = new Map<string, AssistantRoster["bots"][number]>();
  for (const bot of parsed.bots) {
    const id = normalizeBotId(bot.id);
    const normalized: AssistantRoster["bots"][number] = {
      id,
      name: bot.name,
      icon: bot.icon,
      prompt: bot.prompt,
      ...(bot.preferredApps !== undefined ? { preferredApps: [...bot.preferredApps] } : {}),
      removed: bot.removed,
      updatedAt: bot.updatedAt,
    };
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, normalized);
    } else if (existing.removed && !normalized.removed) {
      byId.set(id, normalized);
    } else if (bot.id === "demos" && existing.id === "demos") {
      byId.set(id, normalized);
    }
  }
  return {
    bots: [...byId.values()],
    main: parsed.main === "pol" ? "demos" : parsed.main,
    groups: { ...parsed.groups },
  };
}

function parseCityAgentsJson(raw: string): CityAgentEntry[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const ids = new Set<string>();
  const out: CityAgentEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return undefined;
    const rec = item as Record<string, unknown>;
    const { id, name, duty, status, revision } = rec;
    if (
      typeof id !== "string" ||
      !BOT_ID_RE.test(id) ||
      ids.has(id) ||
      typeof name !== "string" ||
      name.length > 140 ||
      typeof duty !== "string" ||
      duty.length > 1500 ||
      !CITY_AGENT_STATUSES.has(status) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 1
    ) {
      return undefined;
    }
    ids.add(id);
    out.push({
      id,
      name,
      duty,
      status: status as CityAgentEntry["status"],
      revision,
    });
  }
  return out;
}

function parseDispatchAgentId(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined;
  const dispatch = meta.dispatch;
  if (!dispatch || typeof dispatch !== "object") return undefined;
  return nonEmptyString((dispatch as Record<string, unknown>).agentId);
}

function extractLastTurnInput(meta: Record<string, unknown> | undefined): { readonly text: string; readonly at?: number } | undefined {
  if (!meta || !Array.isArray(meta.turnInputs)) return undefined;
  for (let i = meta.turnInputs.length - 1; i >= 0; i--) {
    const item = meta.turnInputs[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const text = nonEmptyString(rec.text);
    if (text) {
      const at = finiteInt(rec.at);
      return at !== undefined ? { text, at } : { text };
    }
  }
  return undefined;
}

function extractLatestCheckpointText(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta || !Array.isArray(meta.checkpointStates)) return undefined;
  for (let i = meta.checkpointStates.length - 1; i >= 0; i--) {
    const entry = meta.checkpointStates[i];
    if (!entry || typeof entry !== "object") continue;
    const state = (entry as Record<string, unknown>).state;
    if (!state || typeof state !== "object") continue;
    const text = nonEmptyString((state as Record<string, unknown>).text);
    if (text) return text;
  }
  return undefined;
}

function splitLegacyMemoryMarkdown(
  markdown: string,
  today: string,
  warn: (message: string) => void,
  label: string,
): { readonly active: string[]; readonly archive: string[] } {
  const active: string[] = [];
  const archive: string[] = [];
  const seenActive = new Set<string>();
  const seenArchive = new Set<string>();
  let currentTopic = "";

  for (const rawLine of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === "(No saved memories yet.)" || /^---+$/.test(trimmed) || EMPTY_MEMORY_HEADING_RE.test(trimmed)) {
      continue;
    }
    const heading = /^#{1,3}\s+(.+?)\s*$/.exec(trimmed);
    if (heading) {
      const title = (heading[1] ?? "").trim();
      currentTopic = title.toLowerCase() === "general" ? "" : title;
      continue;
    }
    if (looksLikeCredential(trimmed)) {
      warn(`Skipped credential-like memory entry while importing ${label}.`);
      continue;
    }
    const stripped = trimmed.replace(/^(?:[-*]|\d+\.)\s+/, "").trim();
    if (!stripped || stripped === "(No saved memories yet.)") continue;
    const body =
      currentTopic && !stripped.toLowerCase().startsWith(`${currentTopic.toLowerCase()}:`) ? `${currentTopic}: ${stripped}` : stripped;
    const entry = `- ${body}`;
    const ended = memoryEndDate(entry);
    if (ended !== null && ended < today) {
      if (!seenArchive.has(entry)) {
        seenArchive.add(entry);
        archive.push(entry);
      }
    } else if (!seenActive.has(entry)) {
      seenActive.add(entry);
      active.push(entry);
    }
  }

  return { active, archive };
}

function makeReport(
  status: LegacyImportReport["status"],
  counters: {
    readonly botsImported: number;
    readonly rostersMerged: number;
    readonly memoryDocsImported: number;
    readonly threadsImported: number;
    readonly messagesImported: number;
    readonly historyEntriesIndexed: number;
  },
  warnings: readonly string[],
): LegacyImportReport {
  return {
    status,
    migration: LEGACY_HOST_IMPORT_MIGRATION,
    botsImported: counters.botsImported,
    rostersMerged: counters.rostersMerged,
    memoryDocsImported: counters.memoryDocsImported,
    threadsImported: counters.threadsImported,
    messagesImported: counters.messagesImported,
    historyEntriesIndexed: counters.historyEntriesIndexed,
    warnings: [...warnings],
  };
}

export function importLegacyHostAssets(options: LegacyImportOptions): LegacyImportReport {
  const warnings: string[] = [];
  const warn = (message: string, error?: unknown): void => {
    warnings.push(message);
    try {
      options.onWarn?.(message, error);
    } catch {}
  };
  const counters = {
    botsImported: 0,
    rostersMerged: 0,
    memoryDocsImported: 0,
    threadsImported: 0,
    messagesImported: 0,
    historyEntriesIndexed: 0,
  };

  const hostSqlitePath = join(options.storageRoot, "host.sqlite");
  const hasHostSqlite = existsSync(hostSqlitePath);
  const hasUiRosters = Object.keys(options.lists.current.rosters).length > 0;
  if (!hasHostSqlite && !hasUiRosters) {
    return makeReport("skipped_no_sources", counters, warnings);
  }

  let demosDb: DatabaseSync | undefined;
  let hostDb: DatabaseSync | undefined;
  let inTx = false;

  try {
    mkdirSync(options.demosDir, { recursive: true });
    demosDb = new DatabaseSync(join(options.demosDir, "demos.sqlite"));
    demosDb.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    demosDb.exec(`
      CREATE TABLE IF NOT EXISTS demos_migrations (
        name TEXT PRIMARY KEY,
        completed_at INTEGER NOT NULL
      ) STRICT;
    `);

    const migrated = demosDb.prepare("SELECT 1 FROM demos_migrations WHERE name = ?").get(LEGACY_HOST_IMPORT_MIGRATION);
    if (migrated) {
      return makeReport("already_migrated", counters, warnings);
    }

    const legacyTables = new Set<string>();
    if (hasHostSqlite) {
      hostDb = new DatabaseSync(hostSqlitePath, { readOnly: true });
      const rows = hostDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'agent_%'").all() as {
        name?: unknown;
      }[];
      for (const row of rows) {
        if (typeof row.name === "string") legacyTables.add(row.name);
      }
    }

    const collab = new CollabStore(demosDb);
    const memory = new SqliteMarkdownMemoryStore(demosDb);
    const history = new BotHistoryIndex(demosDb);

    demosDb.exec("BEGIN IMMEDIATE");
    inTx = true;

    const nowMs = Date.now();
    const today = latestEndedDate(new Date(nowMs));
    const currentLists = options.lists.current;
    const nextRosters: Record<string, { readonly revision: string; readonly state: string }> = {
      ...currentLists.rosters,
    };
    let rostersChanged = false;
    let nextCityAgents: readonly CityAgentEntry[] | undefined;

    if (hostDb && legacyTables.has("agent_rosters")) {
      const cols = tableColumns(hostDb, "agent_rosters");
      if (cols.has("city") && cols.has("owner_did") && cols.has("state")) {
        const rows = hostDb
          .prepare(
            `SELECT owner_did, ${selectColumn(cols, "revision")}, state
             FROM agent_rosters
             WHERE city = ?`,
          )
          .all(options.city)
          .map(toLegacyRosterRow);

        for (const row of rows) {
          const ownerDid = nonEmptyString(row.owner_did);
          const rawState = typeof row.state === "string" ? row.state : undefined;
          if (!ownerDid || rawState === undefined) continue;

          if (ownerDid === options.city) {
            if (currentLists.cityAgents === undefined) {
              const parsedCityAgents = parseCityAgentsJson(rawState);
              if (!parsedCityAgents) {
                warn(`Skipped malformed legacy city roster for ${ownerDid}.`);
              } else {
                nextCityAgents = parsedCityAgents;
                counters.rostersMerged += 1;
              }
            }
            continue;
          }

          const parsedLegacy = parseAssistantRoster(rawState);
          if (!parsedLegacy) {
            warn(`Skipped malformed legacy assistant roster for ${ownerDid}.`);
            continue;
          }
          const normalizedLegacy = normalizeRoster(parsedLegacy);
          const existingSaved = nextRosters[ownerDid];
          if (!existingSaved) {
            nextRosters[ownerDid] = {
              revision: nonEmptyString(row.revision) ?? randomUUID().slice(0, 10),
              state: JSON.stringify(normalizedLegacy),
            };
            rostersChanged = true;
            counters.rostersMerged += 1;
            continue;
          }

          const parsedExisting = parseAssistantRoster(existingSaved.state);
          if (!parsedExisting) {
            warn(`Kept unparseable existing ui-state roster for ${ownerDid} without overwriting.`);
            continue;
          }
          const existingIds = new Set(parsedExisting.bots.map((b) => normalizeBotId(b.id)));
          const missingBots = normalizedLegacy.bots.filter((b) => !existingIds.has(b.id));
          const missingGroups: Record<string, string> = {};
          for (const [groupId, groupName] of Object.entries(normalizedLegacy.groups)) {
            if (!Object.hasOwn(parsedExisting.groups, groupId)) {
              missingGroups[groupId] = groupName;
            }
          }
          if (missingBots.length > 0 || Object.keys(missingGroups).length > 0) {
            const mergedRoster: AssistantRoster = {
              bots: [...parsedExisting.bots, ...missingBots],
              main: parsedExisting.main || normalizedLegacy.main,
              groups: { ...missingGroups, ...parsedExisting.groups },
            };
            nextRosters[ownerDid] = {
              revision: randomUUID().slice(0, 10),
              state: JSON.stringify(mergedRoster),
            };
            rostersChanged = true;
            counters.rostersMerged += 1;
          }
        }
      }
    }

    const candidates = new Map<string, { readonly ownerId: string; readonly botId: string; readonly data: BotCandidate }>();
    const removedBots = new Set<string>();
    const candidateKey = (ownerId: string, botId: string) => `${ownerId}\0${botId}`;
    const upsertCandidate = (
      ownerId: string,
      botId: string,
      patch: { readonly displayName?: string; readonly soul?: string; readonly botOnly?: boolean; readonly updatedAt?: number },
    ): void => {
      const key = candidateKey(ownerId, botId);
      const existing = candidates.get(key);
      if (!existing) {
        candidates.set(key, {
          ownerId,
          botId,
          data: {
            ...(patch.displayName ? { displayName: patch.displayName } : {}),
            ...(patch.soul ? { soul: patch.soul } : {}),
            botOnly: patch.botOnly === true || ownerId === options.city,
            ...(patch.updatedAt !== undefined ? { updatedAt: patch.updatedAt } : {}),
          },
        });
        return;
      }
      if (!existing.data.displayName && patch.displayName) existing.data.displayName = patch.displayName;
      if (!existing.data.soul && patch.soul) existing.data.soul = patch.soul;
      if (patch.botOnly) existing.data.botOnly = true;
      if (existing.data.updatedAt === undefined && patch.updatedAt !== undefined) existing.data.updatedAt = patch.updatedAt;
    };

    for (const [ownerDid, saved] of Object.entries(nextRosters)) {
      if (ownerDid === options.city) continue;
      const parsed = parseAssistantRoster(saved.state);
      if (!parsed) {
        warn(`Skipped malformed ui-state roster for ${ownerDid}.`);
        continue;
      }
      for (const bot of parsed.bots) {
        const botId = normalizeBotId(bot.id);
        if (bot.removed) {
          removedBots.add(candidateKey(ownerDid, botId));
          continue;
        }
        const updatedAt = finiteInt(bot.updatedAt);
        const prompt = nonEmptyString(bot.prompt);
        upsertCandidate(ownerDid, botId, {
          displayName: nonEmptyString(bot.name) ?? botId,
          ...(prompt !== undefined ? { soul: prompt } : {}),
          botOnly: false,
          ...(updatedAt !== undefined && updatedAt > 0 ? { updatedAt } : {}),
        });
      }
    }

    if (nextCityAgents) {
      for (const agent of nextCityAgents) {
        if (agent.status === "revoked") continue;
        const duty = nonEmptyString(agent.duty);
        upsertCandidate(options.city, normalizeBotId(agent.id), {
          displayName: nonEmptyString(agent.name) ?? agent.id,
          ...(duty !== undefined ? { soul: duty } : {}),
          botOnly: true,
        });
      }
    }

    const headSummaryByHomeJob = new Map<string, string>();
    const headSummaryByBot = new Map<string, string>();
    if (hostDb && legacyTables.has("agent_bot_heads")) {
      const cols = tableColumns(hostDb, "agent_bot_heads");
      if (cols.has("city") && cols.has("owner_did") && cols.has("bot_id")) {
        const rows = hostDb
          .prepare(
            `SELECT owner_did, bot_id,
                    ${selectColumn(cols, "home_job_id")},
                    ${selectColumn(cols, "soul_text")},
                    ${selectColumn(cols, "last_summary")},
                    ${selectColumn(cols, "updated_at")}
             FROM agent_bot_heads
             WHERE city = ?`,
          )
          .all(options.city)
          .map(toLegacyBotHeadRow);

        for (const row of rows) {
          const ownerId = nonEmptyString(row.owner_did);
          if (!ownerId) continue;
          const botId = normalizeBotId(row.bot_id);
          const homeJobId = nonEmptyString(row.home_job_id);
          const summary = nonEmptyString(row.last_summary);
          if (homeJobId && summary) headSummaryByHomeJob.set(homeJobId, summary);
          if (summary && !headSummaryByBot.has(candidateKey(ownerId, botId))) {
            headSummaryByBot.set(candidateKey(ownerId, botId), summary);
          }
          if (removedBots.has(candidateKey(ownerId, botId))) continue;
          const soul = nonEmptyString(row.soul_text);
          const updatedAt = finiteInt(row.updated_at);
          upsertCandidate(ownerId, botId, {
            ...(soul ? { soul } : {}),
            botOnly: ownerId === options.city,
            ...(updatedAt !== undefined && updatedAt > 0 ? { updatedAt } : {}),
          });
        }
      }
    }

    for (const { ownerId, botId, data } of candidates.values()) {
      const existing = collab.getBot(ownerId, botId);
      if (!existing) {
        collab.ensureBot({
          ownerId,
          botId,
          displayName: data.displayName ?? botId,
          soul: data.soul ?? "",
          ...(data.botOnly ? { botOnly: true } : {}),
          ...(data.updatedAt !== undefined ? { now: data.updatedAt } : {}),
        });
        counters.botsImported += 1;
        continue;
      }
      const needsName =
        (!existing.displayName.trim() || existing.displayName === botId) && Boolean(data.displayName && data.displayName !== botId);
      const needsSoul = !existing.soul.trim() && Boolean(data.soul);
      if (needsName || needsSoul) {
        collab.ensureBot({
          ownerId,
          botId,
          ...(needsName && data.displayName ? { displayName: data.displayName } : {}),
          ...(needsSoul && data.soul ? { soul: data.soul } : {}),
          now: existing.updatedAt,
        });
        counters.botsImported += 1;
      }
    }

    if (hostDb && legacyTables.has("agent_memory_docs")) {
      const cols = tableColumns(hostDb, "agent_memory_docs");
      if (cols.has("city") && cols.has("owner_did") && cols.has("scope") && cols.has("bot_id") && cols.has("markdown")) {
        const rows = hostDb
          .prepare(
            `SELECT owner_did, scope, bot_id, markdown, ${selectColumn(cols, "updated_at")}
             FROM agent_memory_docs
             WHERE city = ?`,
          )
          .all(options.city)
          .map(toLegacyMemoryDocRow);

        const grouped = new Map<
          string,
          {
            readonly ownerId: string;
            readonly scope: "user" | "bot";
            readonly botId: string;
            readonly active: string[];
            readonly archive: string[];
            readonly seenActive: Set<string>;
            readonly seenArchive: Set<string>;
            updatedAt: number;
          }
        >();

        for (const row of rows) {
          const ownerId = nonEmptyString(row.owner_did);
          const rawScope = nonEmptyString(row.scope);
          const markdown = typeof row.markdown === "string" ? row.markdown : "";
          if (!ownerId || !rawScope || !markdown.trim()) continue;

          let targetScope: "user" | "bot";
          let targetBotId: string;
          if (rawScope === "user") {
            targetScope = "user";
            targetBotId = "__shared__";
          } else if (rawScope === "bot" || rawScope === "city") {
            targetScope = "bot";
            targetBotId = normalizeBotId(row.bot_id);
          } else {
            warn(`Skipped unknown legacy memory scope "${rawScope}" for ${ownerId}.`);
            continue;
          }

          const label = `${ownerId}/${targetScope}/${targetBotId}`;
          const split = splitLegacyMemoryMarkdown(markdown, today, warn, label);
          if (split.active.length === 0 && split.archive.length === 0) continue;

          const key = `${ownerId}\0${targetScope}\0${targetBotId}`;
          let bucket = grouped.get(key);
          const rowUpdated = finiteInt(row.updated_at) ?? nowMs;
          if (!bucket) {
            bucket = {
              ownerId,
              scope: targetScope,
              botId: targetBotId,
              active: [],
              archive: [],
              seenActive: new Set(),
              seenArchive: new Set(),
              updatedAt: rowUpdated,
            };
            grouped.set(key, bucket);
          } else if (rowUpdated > bucket.updatedAt) {
            bucket.updatedAt = rowUpdated;
          }

          for (const line of split.active) {
            if (!bucket.seenActive.has(line)) {
              bucket.seenActive.add(line);
              bucket.active.push(line);
            }
          }
          for (const line of split.archive) {
            if (!bucket.seenArchive.has(line)) {
              bucket.seenArchive.add(line);
              bucket.archive.push(line);
            }
          }
        }

        for (const bucket of grouped.values()) {
          if (bucket.active.length > 0) {
            const existing = memory.readDoc(bucket.ownerId, bucket.scope, bucket.botId, "MEMORY.md");
            if (!existing?.content.trim()) {
              memory.commitDoc({
                ownerId: bucket.ownerId,
                scope: bucket.scope,
                botId: bucket.botId,
                path: "MEMORY.md",
                content: `${bucket.active.join("\n")}\n`,
                actorId: bucket.ownerId,
                now: bucket.updatedAt,
              });
              counters.memoryDocsImported += 1;
            }
          }
          if (bucket.archive.length > 0) {
            const existing = memory.readDoc(bucket.ownerId, bucket.scope, bucket.botId, "ARCHIVE.md");
            if (!existing?.content.trim()) {
              memory.commitDoc({
                ownerId: bucket.ownerId,
                scope: bucket.scope,
                botId: bucket.botId,
                path: "ARCHIVE.md",
                content: `${bucket.archive.join("\n")}\n`,
                actorId: bucket.ownerId,
                now: bucket.updatedAt,
              });
              counters.memoryDocsImported += 1;
            }
          }
        }
      }
    }

    if (hostDb && legacyTables.has("agent_threads")) {
      const cols = tableColumns(hostDb, "agent_threads");
      if (cols.has("id") && cols.has("city") && cols.has("owner_did")) {
        const orderClause = cols.has("created_at") ? "ORDER BY created_at ASC, id ASC" : "ORDER BY id ASC";
        const rows = hostDb
          .prepare(
            `SELECT id, owner_did,
                    ${selectColumn(cols, "asker_did")},
                    ${selectColumn(cols, "bot_id")},
                    ${selectColumn(cols, "dispatch_kind")},
                    ${selectColumn(cols, "parent_job_id")},
                    ${selectColumn(cols, "state")},
                    ${selectColumn(cols, "ask")},
                    ${selectColumn(cols, "text")},
                    ${selectColumn(cols, "stop_reason")},
                    ${selectColumn(cols, "error")},
                    ${selectColumn(cols, "created_at")},
                    ${selectColumn(cols, "updated_at")},
                    ${selectColumn(cols, "meta_json")}
             FROM agent_threads
             WHERE city = ?
             ${orderClause}`,
          )
          .all(options.city)
          .map(toLegacyThreadRow);

        const threadCountByBot = new Map<string, number>();
        const parsedRows: {
          readonly row: LegacyThreadRow;
          readonly threadId: string;
          readonly ownerId: string;
          readonly askerId: string;
          readonly botId: string;
          readonly meta: Record<string, unknown> | undefined;
        }[] = [];

        for (const row of rows) {
          const threadId = nonEmptyString(row.id);
          const ownerId = nonEmptyString(row.owner_did);
          if (!threadId || !ownerId) continue;
          const askerId = nonEmptyString(row.asker_did) ?? ownerId;
          let meta: Record<string, unknown> | undefined;
          const rawMeta = nonEmptyString(row.meta_json);
          if (rawMeta) {
            try {
              const parsed = JSON.parse(rawMeta);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                meta = parsed as Record<string, unknown>;
              }
            } catch (err) {
              warn(`Invalid meta_json on legacy thread ${threadId}; importing base columns only.`, err);
            }
          }
          const botId = normalizeBotId(nonEmptyString(row.bot_id) ?? parseDispatchAgentId(meta));
          const key = candidateKey(ownerId, botId);
          threadCountByBot.set(key, (threadCountByBot.get(key) ?? 0) + 1);
          parsedRows.push({ row, threadId, ownerId, askerId, botId, meta });
        }

        const updateThreadStmt = demosDb.prepare(
          "UPDATE demos_threads SET state = ?, tokens = 0, is_home = 0, created_at = ?, updated_at = ? WHERE thread_id = ?",
        );
        const hasHistoryEntryStmt = demosDb.prepare("SELECT 1 FROM demos_bot_history WHERE conversation_id = ? AND entry_id = ?");

        for (const { row, threadId, ownerId, askerId, botId, meta } of parsedRows) {
          if (collab.getThread(threadId)) continue;

          const createdAt = finiteInt(row.created_at) ?? nowMs;
          const updatedAt = finiteInt(row.updated_at) ?? createdAt;
          const targetState = nonEmptyString(row.state) === "stopped" ? "stopped" : "idle";
          const firstAsk = nonEmptyString(row.ask);
          const title = firstAsk ? (firstAsk.split(/\r?\n/)[0]?.trim() || firstAsk).slice(0, 64) : "Conversation";

          const hadBot = collab.getBot(ownerId, botId) !== undefined;
          if (!hadBot && ownerId === options.city) {
            collab.ensureBot({
              ownerId,
              botId,
              botOnly: true,
              now: createdAt,
            });
          }
          collab.createThread({
            threadId,
            ownerId,
            botId,
            title,
            isHome: false,
            now: createdAt,
          });
          if (!hadBot) counters.botsImported += 1;
          counters.threadsImported += 1;

          const convId = legacyConversationId(threadId);
          let nextEntryId = 1;
          const indexHistory = (role: "user" | "assistant", author: string, text: string, at: number): void => {
            const entryId = nextEntryId;
            nextEntryId += 1;
            const existed = hasHistoryEntryStmt.get(convId, entryId) !== undefined;
            history.indexEntry({
              ownerId,
              botId,
              threadId,
              isGroupThread: false,
              conversationId: convId,
              entryId,
              role,
              author,
              text,
              createdAt: at,
            });
            if (!existed) counters.historyEntriesIndexed += 1;
          };

          if (firstAsk) {
            const u1 = collab.appendMessage({
              threadId,
              role: "user",
              authorId: askerId,
              requestId: `legacy:${threadId}:u1`,
              blocks: [{ kind: "text", text: firstAsk }],
              now: createdAt,
            });
            if (!u1.duplicate) counters.messagesImported += 1;
            indexHistory("user", askerId, firstAsk, createdAt);
          }

          const lastTurn = extractLastTurnInput(meta);
          if (lastTurn && lastTurn.text !== firstAsk) {
            const u2At = lastTurn.at ?? updatedAt;
            const u2 = collab.appendMessage({
              threadId,
              role: "user",
              authorId: askerId,
              requestId: `legacy:${threadId}:u2`,
              blocks: [{ kind: "text", text: lastTurn.text }],
              now: u2At,
            });
            if (!u2.duplicate) counters.messagesImported += 1;
            indexHistory("user", askerId, lastTurn.text, u2At);
          }

          const botKey = candidateKey(ownerId, botId);
          const fallbackHeadSummary =
            headSummaryByHomeJob.get(threadId) ?? ((threadCountByBot.get(botKey) ?? 0) === 1 ? headSummaryByBot.get(botKey) : undefined);
          const replyText =
            nonEmptyString(row.text) ??
            nonEmptyString(meta?.latestReply) ??
            extractLatestCheckpointText(meta) ??
            fallbackHeadSummary ??
            nonEmptyString(row.error) ??
            nonEmptyString(row.stop_reason);

          if (replyText) {
            const a1 = collab.appendMessage({
              threadId,
              role: "bot",
              authorId: ownerId,
              authorBotId: botId,
              requestId: `legacy:${threadId}:a1`,
              blocks: [{ kind: "text", text: replyText }],
              now: updatedAt,
            });
            if (!a1.duplicate) counters.messagesImported += 1;
            indexHistory("assistant", botId, replyText, updatedAt);
          }

          updateThreadStmt.run(targetState, createdAt, updatedAt, threadId);
        }
      }
    }

    if (rostersChanged || nextCityAgents !== undefined) {
      options.lists.change({
        ...(rostersChanged ? { rosters: nextRosters } : {}),
        ...(nextCityAgents !== undefined ? { cityAgents: nextCityAgents } : {}),
      });
    }

    demosDb
      .prepare("INSERT OR REPLACE INTO demos_migrations (name, completed_at) VALUES (?, ?)")
      .run(LEGACY_HOST_IMPORT_MIGRATION, Date.now());
    demosDb.exec("COMMIT");
    inTx = false;

    return makeReport("completed", counters, warnings);
  } catch (err) {
    if (inTx && demosDb) {
      try {
        demosDb.exec("ROLLBACK");
      } catch {}
    }
    warn(`Legacy host.sqlite import failed: ${err instanceof Error ? err.message : String(err)}`, err);
    return makeReport("failed", counters, warnings);
  } finally {
    if (hostDb) {
      try {
        hostDb.close();
      } catch {}
    }
    if (demosDb) {
      try {
        demosDb.close();
      } catch {}
    }
  }
}
