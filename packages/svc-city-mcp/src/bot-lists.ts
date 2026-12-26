import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CITY_FEED_AGENT, CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import { SvcFailure } from "@pol/svc-kit";

export interface CityAgentEntry {
  readonly id: string;
  readonly name: string;
  readonly duty: string;
  readonly status: "active" | "paused" | "revoked";
  readonly revision: number;
}

export interface CityRoster {
  readonly city: string;
  get(id: string): CityAgentEntry | undefined;
  list(): readonly CityAgentEntry[];
  initialize(legacy: readonly unknown[], defaults?: readonly unknown[]): void;
  migrateBuiltIns(defaults: {
    replay: Pick<CityAgentEntry, "name" | "duty">;
    recap: Pick<CityAgentEntry, "name" | "duty">;
    feed: Pick<CityAgentEntry, "name" | "duty">;
  }): void;
  add(agent: Pick<CityAgentEntry, "id" | "name" | "duty">): void;
  update(id: string, revision: number, patch: Pick<CityAgentEntry, "name" | "duty">): CityAgentEntry;
  setStatus(id: string, revision: number, status: CityAgentEntry["status"], changed?: () => void): void;
}

interface WorkMetaEntry {
  readonly agentId: string;
  readonly bot?: string;
  readonly limit?: number;
}

export interface WorkLimits {
  get(threadId: string): number | undefined;
  set(threadId: string, micros: number): void;
  getMeta?(threadId: string): WorkMetaEntry | undefined;
  setMeta?(threadId: string, meta: WorkMetaEntry): void;
}

interface SavedList {
  readonly revision: string;
  readonly state: string;
}

interface Lists {
  readonly rosters: Readonly<Record<string, SavedList>>;
  readonly studies: Readonly<Record<string, SavedList>>;
  readonly cityAgents?: readonly CityAgentEntry[];
  readonly workLimits: Readonly<Record<string, number>>;
  readonly workMeta?: Readonly<Record<string, WorkMetaEntry>>;
}

const BUILT_IN: readonly CityAgentEntry[] = [
  { id: CITY_REPLAY_AGENT, name: "Replay Agent", duty: "Recording transcription & alignment", status: "active", revision: 1 },
  { id: CITY_RECAP_AGENT, name: "Recap Agent", duty: "Event recap articles & group coordination", status: "active", revision: 1 },
  { id: CITY_FEED_AGENT, name: "Feed Agent", duty: "City feed highlights", status: "active", revision: 1 },
];
const KEPT_LIMITS = 500;
const STATUSES = new Set<unknown>(["active", "paused", "revoked"]);

function checked(value: unknown): CityAgentEntry {
  const { id, name, duty, status, revision } = (value ?? {}) as Record<string, unknown>;
  const fits =
    typeof id === "string" &&
    /^[a-z0-9_-]{1,64}$/i.test(id) &&
    typeof name === "string" &&
    name.length <= 140 &&
    typeof duty === "string" &&
    duty.length <= 1500 &&
    STATUSES.has(status) &&
    Number.isInteger(revision) &&
    Number(revision) >= 1;
  if (!fits) throw new SvcFailure("bad", "Check the city assistant list.");
  return { id, name, duty, status: status as CityAgentEntry["status"], revision: Number(revision) };
}

function readLists(path: string): Lists {
  let raw = "{}";
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const { rosters = {}, studies = {}, cityAgents, workLimits = {}, workMeta = {} } = JSON.parse(raw) as Partial<Lists>;
  return {
    rosters,
    studies,
    ...(cityAgents !== undefined ? { cityAgents } : {}),
    workLimits,
    workMeta,
  };
}

export class BotLists {
  readonly #path: string;
  #lists: Lists;

  constructor(path: string) {
    this.#path = path;
    this.#lists = readLists(path);
  }

  get current(): Lists {
    return this.#lists;
  }

  change(patch: Partial<Lists>): void {
    const next = { ...this.#lists, ...patch };
    mkdirSync(dirname(this.#path), { recursive: true });
    const unfinished = `${this.#path}.tmp`;
    writeFileSync(unfinished, JSON.stringify(next), { mode: 0o600 });
    renameSync(unfinished, this.#path);
    this.#lists = next;
  }

  workLimits(): WorkLimits {
    return {
      get: (threadId) => this.#lists.workLimits[threadId],
      set: (threadId, micros) => {
        const newest = Object.entries(this.#lists.workLimits).slice(1 - KEPT_LIMITS);
        this.change({ workLimits: Object.fromEntries([...newest, [threadId, micros]]) });
      },
      getMeta: (threadId) => this.#lists.workMeta?.[threadId],
      setMeta: (threadId, meta) => {
        const newest = Object.entries(this.#lists.workMeta ?? {}).slice(1 - KEPT_LIMITS);
        this.change({ workMeta: Object.fromEntries([...newest, [threadId, meta]]) });
      },
    };
  }

  cityRoster(city: string): CityRoster {
    const hasExplicit = () => this.#lists.cityAgents !== undefined;
    const list = (): readonly CityAgentEntry[] => this.#lists.cityAgents ?? BUILT_IN;
    const get = (id: string) => list().find((entry) => entry.id === id);
    const replace = (id: string, revision: number, patch: Partial<CityAgentEntry>, changed?: () => void): CityAgentEntry => {
      const now = get(id);
      if (now?.revision !== revision || now.status === "revoked") {
        throw new SvcFailure("bad", "This assistant changed. Review the current version.");
      }
      const before = list();
      const next = checked({ ...now, ...patch, revision: revision + 1 });
      this.change({ cityAgents: before.map((entry) => (entry.id === id ? next : entry)) });
      try {
        changed?.();
      } catch (err) {
        this.change({ cityAgents: before });
        throw err;
      }
      return next;
    };
    return {
      city,
      get,
      list,
      initialize: (legacy, defaults = []) => {
        const prior = legacy.map(checked);
        const defEntries = defaults.map(checked);
        const entries = hasExplicit() ? [...(this.#lists.cityAgents ?? [])] : [];
        if (entries.length && prior.length) {
          const saved = new Map(entries.map((entry) => [entry.id, JSON.stringify(entry)]));
          if (prior.some((entry) => saved.get(entry.id) !== JSON.stringify(entry))) {
            throw new SvcFailure("bad", "Check both city rosters.");
          }
        }
        if (!entries.length) entries.push(...prior);
        for (const agent of defEntries) {
          if (!entries.some((entry) => entry.id === agent.id)) entries.unshift(agent);
        }
        if (entries.length > 0 || !hasExplicit()) {
          this.change({ cityAgents: entries });
        }
      },
      migrateBuiltIns: (defaults) => {
        const entries = hasExplicit() ? [...(this.#lists.cityAgents ?? [])] : [];
        const byId = new Map(entries.map((entry) => [entry.id, entry]));
        const materials = byId.get("materials");
        const pairing = byId.get("pairing");
        const legacyReplay = [materials, pairing].filter((item): item is CityAgentEntry => item !== undefined);
        const replayStatus: CityAgentEntry["status"] = !legacyReplay.length
          ? "active"
          : legacyReplay.some((item) => item.status === "active")
            ? "active"
            : legacyReplay.some((item) => item.status === "paused")
              ? "paused"
              : "revoked";
        const replay: CityAgentEntry = byId.get(CITY_REPLAY_AGENT) ?? {
          id: CITY_REPLAY_AGENT,
          name: defaults.replay.name,
          duty: defaults.replay.duty,
          status: replayStatus,
          revision: Math.max(1, materials?.revision ?? 1, pairing?.revision ?? 1),
        };
        const legacyEditor = byId.get("assigning-editor");
        const recap: CityAgentEntry = byId.get(CITY_RECAP_AGENT) ?? {
          id: CITY_RECAP_AGENT,
          name: defaults.recap.name,
          duty: defaults.recap.duty,
          status: legacyEditor?.status ?? "active",
          revision: Math.max(1, legacyEditor?.revision ?? 1),
        };
        const feed: CityAgentEntry = byId.get(CITY_FEED_AGENT) ?? {
          id: CITY_FEED_AGENT,
          name: defaults.feed.name,
          duty: defaults.feed.duty,
          status: "active",
          revision: 1,
        };
        const reserved = new Set([CITY_REPLAY_AGENT, CITY_RECAP_AGENT, CITY_FEED_AGENT, "materials", "pairing", "assigning-editor"]);
        const custom = entries.filter((entry) => !reserved.has(entry.id));
        const migratedMeta = Object.fromEntries(
          Object.entries(this.#lists.workMeta ?? {}).map(([k, v]) => [
            k,
            v.agentId === "materials" || v.agentId === "pairing"
              ? { ...v, agentId: CITY_REPLAY_AGENT }
              : v.agentId === "assigning-editor"
                ? { ...v, agentId: CITY_RECAP_AGENT }
                : v,
          ]),
        );
        this.change({ cityAgents: [replay, recap, feed, ...custom], workMeta: migratedMeta });
      },
      add: (agent) => {
        if (get(agent.id)) throw new SvcFailure("bad", "The city already has an assistant with this ID.");
        this.change({ cityAgents: [checked({ ...agent, status: "active", revision: 1 }), ...list()] });
      },
      update: (id, revision, { name, duty }) => replace(id, revision, { name, duty }),
      setStatus: (id, revision, status, changed) => void replace(id, revision, { status }, changed),
    };
  }
}
