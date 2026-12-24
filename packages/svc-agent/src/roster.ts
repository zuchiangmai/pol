import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { type Infer, parseAssistantRoster, s } from "@pol/app-kit";
import { CITY_FEED_AGENT, CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import { type CallContext, SvcFailure } from "@pol/svc-kit";
import { requirePersonalBotOwner } from "./roles.ts";
import type { AgentStore } from "./store.ts";

type Scope = { city: string; owner: string };
type Snapshot = { revision: string; state: string };

const CityAgent = s.object({
  id: s.text(64),
  name: s.text(140),
  duty: s.text(1500),
  status: s.oneOf("active", "paused", "revoked"),
  revision: s.int(),
});
type CityAgent = Infer<typeof CityAgent>;
export type CityRoster = ReturnType<RosterStore["forCity"]>;

function cityAgents(entries: unknown): CityAgent[] {
  if (!Array.isArray(entries)) throw new SvcFailure("bad", "Invalid city roster.");
  const ids = new Set<string>();
  return entries.map((value: unknown) => {
    if (
      !CityAgent.is(value) ||
      Object.keys(value).length !== 5 ||
      value.revision < 1 ||
      ids.has(value.id) ||
      !/^[a-z0-9_-]+$/i.test(value.id)
    )
      throw new SvcFailure("bad", "Check the city assistant list.");
    ids.add(value.id);
    const { id, name, duty, status, revision } = value;
    return { id, name, duty, status, revision };
  });
}

export function rosterScope(city: string, ctx: CallContext, isCoordinator: (did: string) => boolean): Scope {
  if (!ctx.asker || ctx.to !== city || ctx.holder !== undefined || ctx.cap !== undefined) throw new SvcFailure("deny");
  return { city, owner: requirePersonalBotOwner(city, ctx.asker, undefined, isCoordinator) };
}

export class RosterStore {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;
  private cached?: { city: string; revision: string; byId: ReadonlyMap<string, CityAgent> };

  constructor(db: DatabaseSync, store: AgentStore) {
    this.db = db;
    this.store = store;
    db.exec(`create table if not exists agent_rosters (
      city text not null, owner_did text not null, revision text not null, state text not null,
      primary key(city,owner_did)
    ) strict`);
  }

  read({ city, owner }: Scope) {
    const row = this.db.prepare("select revision,state from agent_rosters where city=? and owner_did=?").get(city, owner);
    return { revision: String(row?.revision ?? ""), state: String(row?.state ?? ""), conflict: false };
  }

  save(scope: Scope, base: string, state: string) {
    if (scope.city === scope.owner) throw new SvcFailure("deny");
    if (
      typeof base !== "string" ||
      (base && !/^[a-f0-9]{32}$/.test(base)) ||
      typeof state !== "string" ||
      Buffer.byteLength(state) > 1_048_576 ||
      !parseAssistantRoster(state)
    )
      throw new SvcFailure("bad", "Check the assistant list.");
    return this.update(scope, (prior) => (prior.revision === base ? state : undefined));
  }

  private update(scope: Scope, edit: (prior: Snapshot) => string | undefined, changed?: () => void) {
    return this.store.transaction(() => {
      const prior = this.read(scope);
      const state = edit(prior);
      if (state === undefined) return { ...prior, conflict: true };
      if (prior.state === state) return prior;
      const revision = randomBytes(16).toString("hex");
      this.db
        .prepare(`insert into agent_rosters(city,owner_did,revision,state) values(?,?,?,?)
        on conflict(city,owner_did) do update set revision=excluded.revision,state=excluded.state`)
        .run(scope.city, scope.owner, revision, state);
      changed?.();
      return { revision, state, conflict: false };
    });
  }

  private index(scope: Scope) {
    const { city, owner } = scope;
    const row = this.db.prepare("select revision from agent_rosters where city=? and owner_did=?").get(city, owner);
    if (this.cached?.city === city && this.cached.revision === row?.revision) return this.cached.byId;
    const { state, revision } = this.read(scope);
    const entries = state ? cityAgents(JSON.parse(state)) : [];
    const byId = new Map(entries.map((entry) => [entry.id, Object.freeze(entry)]));
    this.cached = { city, revision, byId };
    return byId;
  }

  forCity(city: string) {
    const scope = { city, owner: city };
    const change = (edit: (entries: CityAgent[]) => void, changed?: () => void) => {
      this.update(
        scope,
        ({ state }) => {
          const entries = state ? cityAgents(JSON.parse(state)) : [];
          edit(entries);
          return JSON.stringify(cityAgents(entries));
        },
        changed,
      );
    };
    return {
      city,
      list: () => Array.from(this.index(scope).values()),
      get: (id: string) => this.index(scope).get(id),
      initialize: (legacy: readonly unknown[], defaults: readonly unknown[] = []) => {
        const prior = cityAgents(legacy);
        change((entries) => {
          if (entries.length && prior.length) {
            const saved = new Map(entries.map((entry) => [entry.id, JSON.stringify(entry)]));
            if (prior.some((entry) => saved.get(entry.id) !== JSON.stringify(entry)))
              throw new SvcFailure("bad", "Check both city rosters.");
          }
          if (!entries.length) entries.push(...prior);
          for (const agent of cityAgents(defaults)) if (!entries.some((entry) => entry.id === agent.id)) entries.unshift(agent);
        });
      },
      migrateBuiltIns: (defaults: {
        replay: Pick<CityAgent, "name" | "duty">;
        recap: Pick<CityAgent, "name" | "duty">;
        feed: Pick<CityAgent, "name" | "duty">;
      }) =>
        this.store.transaction(() => {
          change((entries) => {
            const byId = new Map(entries.map((entry) => [entry.id, entry]));
            const materials = byId.get("materials");
            const pairing = byId.get("pairing");
            const legacyReplay = [materials, pairing].filter((item): item is CityAgent => item !== undefined);
            const replayStatus: CityAgent["status"] = !legacyReplay.length
              ? "active"
              : legacyReplay.some((item) => item.status === "active")
                ? "active"
                : legacyReplay.some((item) => item.status === "paused")
                  ? "paused"
                  : "revoked";
            const replay: CityAgent = byId.get(CITY_REPLAY_AGENT) ?? {
              id: CITY_REPLAY_AGENT,
              name: defaults.replay.name,
              duty: defaults.replay.duty,
              status: replayStatus,
              revision: Math.max(1, materials?.revision ?? 1, pairing?.revision ?? 1),
            };
            const legacyEditor = byId.get("assigning-editor");
            const recap: CityAgent = byId.get(CITY_RECAP_AGENT) ?? {
              id: CITY_RECAP_AGENT,
              name: defaults.recap.name,
              duty: defaults.recap.duty,
              status: legacyEditor?.status ?? "active",
              revision: Math.max(1, legacyEditor?.revision ?? 1),
            };
            const feed: CityAgent = byId.get(CITY_FEED_AGENT) ?? {
              id: CITY_FEED_AGENT,
              name: defaults.feed.name,
              duty: defaults.feed.duty,
              status: "active",
              revision: 1,
            };
            const reserved = new Set([CITY_REPLAY_AGENT, CITY_RECAP_AGENT, CITY_FEED_AGENT, "materials", "pairing", "assigning-editor"]);
            const custom = entries.filter((entry) => !reserved.has(entry.id));
            entries.splice(0, entries.length, replay, recap, feed, ...custom);
          });
          const legacyMappings: readonly [string, string][] = [
            ["materials", CITY_REPLAY_AGENT],
            ["pairing", CITY_REPLAY_AGENT],
            ["assigning-editor", CITY_RECAP_AGENT],
          ];
          const copySkills = this.db.prepare(`
            insert or ignore into agent_bot_skills (
              city, owner_did, bot_id, slug, name, description, content, origin, steps_json, updated_at, previous
            )
            select city, owner_did, ?, slug, name, description, content, origin, steps_json, updated_at, previous
            from agent_bot_skills
            where city = ? and owner_did = ? and bot_id = ?
          `);
          const deleteSkills = this.db.prepare("delete from agent_bot_skills where city = ? and owner_did = ? and bot_id = ?");
          const deleteEmptyDoc = this.db.prepare(
            "delete from agent_memory_docs where city = ? and owner_did = ? and scope = 'city' and bot_id = ?",
          );
          for (const [legacyBot, targetBot] of legacyMappings) {
            const targetMemories = this.store.listMemories(city, city, targetBot);
            const existingIds = new Set(targetMemories.map((row) => row.id));
            const existingKeys = new Set(targetMemories.map((row) => `${row.topic.toLowerCase()}\0${row.text}`));
            const legacyRows = [...this.store.listMemories(city, city, legacyBot)].reverse();
            for (const row of legacyRows) {
              const contentKey = `${row.topic.toLowerCase()}\0${row.text}`;
              if (!existingKeys.has(contentKey)) {
                const saved = this.store.saveMemory({
                  city,
                  owner: city,
                  bot: targetBot,
                  ...(existingIds.has(row.id) ? {} : { id: row.id }),
                  topic: row.topic,
                  text: row.text,
                  ...(row.endsOn ? { endsOn: row.endsOn } : {}),
                  ...(row.origin ? { origin: row.origin } : {}),
                  ...(row.kind ? { kind: row.kind } : {}),
                  ...(row.confirmedIn ? { confirmedIn: row.confirmedIn } : {}),
                  now: row.updatedAt,
                });
                existingIds.add(saved.id);
                existingKeys.add(contentKey);
              }
              this.store.deleteMemory(city, city, legacyBot, row.id);
            }
            deleteEmptyDoc.run(city, city, legacyBot);
            copySkills.run(targetBot, city, city, legacyBot);
            deleteSkills.run(city, city, legacyBot);
          }
        }),
      add: (agent: Pick<CityAgent, "id" | "name" | "duty">) =>
        change((entries) => entries.unshift({ ...agent, status: "active", revision: 1 })),
      update: (id: string, revision: number, patch: Pick<CityAgent, "name" | "duty">): CityAgent => {
        let updated: CityAgent | undefined;
        change((entries) => {
          const index = entries.findIndex((entry) => entry.id === id);
          const agent = entries[index];
          if (!agent || agent.revision !== revision || agent.status === "revoked")
            throw new SvcFailure("bad", "This assistant changed. Review the current version.");
          updated = { ...agent, name: patch.name, duty: patch.duty, revision: revision + 1 };
          entries[index] = updated;
        });
        if (!updated) throw new SvcFailure("bad", "This assistant changed. Review the current version.");
        return Object.freeze(updated);
      },
      setStatus: (id: string, revision: number, status: CityAgent["status"], changed?: () => void) =>
        change((entries) => {
          const index = entries.findIndex((entry) => entry.id === id);
          const agent = entries[index];
          if (!agent || agent.revision !== revision || agent.status === "revoked")
            throw new SvcFailure("bad", "This assistant changed. Review the current version.");
          entries[index] = { ...agent, status, revision: revision + 1 };
        }, changed),
    };
  }
}
