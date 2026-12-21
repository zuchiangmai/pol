import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  hashCommandInput,
  recapArticles,
  recapSource,
  type StudyEvidence,
  type StudyState,
  studyLessons,
  studyStateSchema,
} from "@pol/app-kit";
import type { Storage } from "@pol/host";
import { asObject, type CallContext, SvcFailure, type Who } from "@pol/svc-kit";
import { recapStillPublic, recapVersion } from "./recap-sources.ts";
import { requirePersonalBotOwner } from "./roles.ts";
import type { AgentJobRow, AgentStore } from "./store.ts";
import { taskProject } from "./turn-context.ts";

const INTERVAL_MS = 3000;
const RETRY_MS = 60_000;
const BATCH_SIZE = 8;
const MAX_CHECKS = 512;
const MAX_BYTES = 512 * 1024;
const HASH = /^[0-9a-f]{64}$/;
const JOB = /^ag_[0-9a-f]{16}$/;
const REVISION = /^[0-9a-f]{32}$/;
const empty = { revision: "", state: "", learned: "[]", pending: false, conflict: false };
const fields = (value: object, keys: string[]) => Object.keys(value).every((k) => keys.includes(k));
const invalid = () => new SvcFailure("bad", "Check the project settings and writing preferences.");

type Scope = { city: string; owner: string; bot: string };

export function reviewCommand(prompt: string) {
  const text = prompt.trim();
  const english = /^(?:please +)?(pause|resume) +automatic +(review|learning)[.!]?$/i.exec(text);
  if (english) {
    const enabled = english[1]?.toLowerCase() === "resume";
    return { enabled, reply: enabled ? "Automatic review resumed." : "Automatic review paused." };
  }
  const chinese = /^(?:[请請]你?)?(暂停|暫停|恢复|恢復)(?:自动|自動)(?:复盘|復盤|学习|學習)[。.!！]?$/.exec(text);
  if (!chinese) return;
  const enabled = chinese[1]?.startsWith("恢") === true;
  if (text.includes("自動")) return { enabled, reply: enabled ? "已恢復自動復盤。" : "已暫停自動復盤。" };
  return { enabled, reply: enabled ? "已恢复自动复盘。" : "已暂停自动复盘。" };
}

interface ReviewOptions {
  city: string;
  storage?: Storage;
  is: (asker: string | undefined, who: Who) => boolean;
  now: () => number;
  onStudyError?: () => void;
}

export function studyScope(city: string, ctx: CallContext, bot: string, isCoordinator: (did: string) => boolean): Scope {
  if (!ctx.asker || ctx.to !== city || ctx.cap !== undefined || ctx.holder !== undefined) throw new SvcFailure("deny");
  const owner = requirePersonalBotOwner(city, ctx.asker, undefined, isCoordinator);
  if (typeof bot !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(bot)) throw invalid();
  return { city, owner, bot };
}

function parse(text: string): StudyState {
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_BYTES) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!studyStateSchema.is(value) || !fields(value, ["book", "evidence"])) throw invalid();
  const { book, evidence } = value;
  const ids = new Set(book.areas.map((a) => a.id));
  if (
    !fields(book, ["revision", "enabled", "current", "areas"]) ||
    (book.revision && !REVISION.test(book.revision)) ||
    book.areas[0]?.id !== "" ||
    ids.size !== book.areas.length ||
    !ids.has(book.current)
  )
    throw invalid();
  for (const area of book.areas) {
    if (
      !fields(area, [
        "id",
        "title",
        "brief",
        "jobs",
        "excluded",
        "examples",
        "ignored",
        "rules",
        "previous",
        "disabled",
        "previousDisabled",
      ]) ||
      (area.id ? !/^[0-9a-f]{24}$/.test(area.id) || !area.title.trim() : !!area.title || !!area.brief) ||
      !area.ignored.every((id) => HASH.test(id)) ||
      ![...area.jobs, ...area.excluded, ...area.examples].every((id) => JOB.test(id))
    )
      throw invalid();
  }
  if (new Set(evidence.map((sample) => sample.job)).size !== evidence.length) throw invalid();
  for (const sample of evidence) {
    if (
      !fields(sample, ["job", "event", "draftId", "version", "changed", "example"]) ||
      !JOB.test(sample.job) ||
      ![sample.event, sample.draftId, sample.version].every((hash) => HASH.test(hash))
    )
      throw invalid();
  }
  return value;
}

function inputs({ book, evidence }: StudyState) {
  const jobs = new Set(evidence.map((entry) => entry.job));
  const included = (id: string) => jobs.has(id);
  const areas = book.areas
    .filter((a) => !a.id || a.jobs.some(included))
    .map((a) => ({
      id: a.id,
      jobs: a.jobs.filter(included),
      excluded: a.excluded.filter(included),
      examples: a.examples.filter(included),
      rules: a.rules,
      disabled: a.disabled ?? [],
      ignored: a.ignored,
    }));
  return hashCommandInput({ enabled: book.enabled, areas, evidence });
}

type StudyJobs = Pick<AgentStore, "getOwnedJob" | "eventsAfter" | "recap" | "transaction">;

export class StudyStore {
  private readonly db: DatabaseSync;
  private readonly store: StudyJobs;

  constructor(db: DatabaseSync, store: StudyJobs) {
    this.db = db;
    this.store = store;
    db.exec(`
      create table if not exists agent_studies (
        city text not null, owner_did text not null, bot_id text not null,
        revision text not null, state text not null, learned text not null,
        pending integer not null, updated_at integer not null,
        primary key(city,owner_did,bot_id)
      ) strict;
      create index if not exists agent_studies_pending on agent_studies(city,updated_at) where pending=1;
    `);
  }

  invalidate({ id, city, asker, bot }: Pick<AgentJobRow, "id" | "city" | "asker" | "bot">, evidenceOnly = false) {
    if (!bot) return;
    this.db
      .prepare(`update agent_studies set pending=1, learned='[]', revision=lower(hex(randomblob(16))),
        state=json_remove(state,coalesce((select '$.evidence['||key||']' from json_each(state,'$.evidence')
          where json_extract(value,'$.job')=? limit 1),'$.absent'))
        where city=? and owner_did=? and bot_id=? and instr(state,?)>0
          and (?=0 or exists(select 1 from json_each(state,'$.evidence') where json_extract(value,'$.job')=?))`)
      .run(id, city, asker, bot, id, Number(evidenceOnly), id);
  }

  bots(city: string, owner: string) {
    const rows = this.db
      .prepare("select bot_id from agent_studies where city=? and owner_did=? order by updated_at desc,bot_id")
      .all(city, owner);
    return new Set(rows.map((row) => String(row.bot_id)));
  }

  read({ city, owner, bot }: Scope) {
    const row = this.db
      .prepare("select revision,state,learned,pending from agent_studies where city=? and owner_did=? and bot_id=?")
      .get(city, owner, bot);
    return row
      ? {
          revision: String(row.revision),
          state: String(row.state),
          learned: String(row.learned),
          pending: row.pending === 1,
          conflict: false,
        }
      : empty;
  }

  private verified(job: AgentJobRow, sample: StudyEvidence) {
    if (job.state !== "done") return false;
    const { city, owner } = job;
    const events = this.store.eventsAfter(job.id, 0);
    const done = events.findLast((event) => event.kind === "done");
    const trigger = events.findLast((event) => event.kind === "routine");
    if (!done || !trigger || done.seq <= trigger.seq || JSON.parse(done.data)?.verified !== true) return false;
    const raw = trigger.data;
    const source = recapSource(raw);
    if (!source || JSON.parse(raw)?.manual !== true || hashCommandInput({ event: source.event }) !== sample.event) return false;
    const articles = recapArticles(job.deliverables, source);
    if (!articles) return false;
    return articles.some(({ lang }) => {
      const receipt =
        source.reviewOnly && articles.length === 1
          ? hashCommandInput({
              viewer: owner,
              city,
              event: source.event,
              recording: source.replacement?.original ?? source.from[0],
              lang,
            }).slice(0, 32)
          : source.id;
      return hashCommandInput({ draftId: `recap-${receipt}-${lang}` }) === sample.draftId;
    });
  }

  private projectJobs({ city, owner, bot }: Scope, state: StudyState, known?: ReadonlyMap<string, StudyEvidence>) {
    const samples = new Map(state.evidence.map((e) => [e.job, e]));
    const ids = new Set(samples.keys());
    for (const a of state.book.areas) for (const job of [...a.jobs, ...a.excluded, ...a.examples]) ids.add(job);
    const projects = new Map<string, string>();
    for (const id of ids) {
      const job = this.store.getOwnedJob(city, owner, id);
      if (!job || job.asker !== owner || job.bot !== bot || job.holder !== undefined || job.cap !== undefined) continue;
      projects.set(id, taskProject(job.clientId).projectId ?? "");
      const sample = samples.get(id);
      if (!known || !sample) continue;
      const old = known.get(id);
      if (old?.event === sample.event && old.draftId === sample.draftId) continue;
      if (!this.verified(job, sample)) samples.delete(id);
    }
    const areas = state.book.areas.map((a) => {
      const matches = (id: string) => projects.has(id) && (!projects.get(id) || projects.get(id) === a.id);
      return { ...a, jobs: a.jobs.filter(matches), excluded: a.excluded.filter(matches), examples: a.examples.filter(matches) };
    });
    const evidence = [...samples.values()].filter(
      (e) => projects.has(e.job) && (!projects.get(e.job) || areas.some((a) => a.id === projects.get(e.job) && a.jobs.includes(e.job))),
    );
    const book =
      JSON.stringify(areas) === JSON.stringify(state.book.areas)
        ? state.book
        : { ...state.book, areas, revision: randomBytes(16).toString("hex") };
    return { projects, state: { book, evidence } };
  }

  reviewRevision({ city, owner, bot }: Scope) {
    const row = this.db
      .prepare("select revision,json_extract(state,'$.book.enabled') enabled from agent_studies where city=? and owner_did=? and bot_id=?")
      .get(city, owner, bot);
    if (!row) return "";
    if (row.enabled === 1) return String(row.revision);
  }

  setReview(scope: Scope, enabled: boolean, now: number) {
    const prior = this.read(scope);
    const state: StudyState = prior.state
      ? parse(prior.state)
      : {
          book: {
            revision: "",
            enabled: true,
            current: "",
            areas: [{ id: "", title: "", brief: "", jobs: [], excluded: [], examples: [], ignored: [], rules: [] }],
          },
          evidence: [],
        };
    if (state.book.enabled === enabled) return;
    const book = { ...state.book, enabled, revision: randomBytes(16).toString("hex") };
    if (this.save(scope, prior.revision, JSON.stringify({ ...state, book }), now, true).conflict) throw new SvcFailure("conflict");
  }

  save(scope: Scope, base: string, text: string, now: number, fromChat = false) {
    const input = { ...parse(text) };
    if (typeof base !== "string" || (base && !REVISION.test(base))) throw invalid();
    const { city, owner, bot } = scope;
    return this.store.transaction(() => {
      const prior = this.read(scope);
      if (prior.state === text) return prior;
      if (prior.revision !== base) return { ...prior, conflict: true };
      const previous = prior.state ? parse(prior.state) : undefined;
      if (!fromChat && previous && !previous.book.enabled) {
        if (input.book.enabled) input.book = { ...input.book, enabled: false, revision: randomBytes(16).toString("hex") };
        const retained = new Set(input.evidence.map((item) => item.job));
        input.evidence = previous.evidence.filter((item) => retained.has(item.job));
      }
      const known = new Map(previous?.evidence.map((e) => [e.job, e]));
      const { state } = this.projectJobs(scope, input, known);
      const next = JSON.stringify(state);
      if (next === prior.state) return prior;
      const revision = randomBytes(16).toString("hex");
      const same = previous && inputs(previous) === inputs(state);
      const pending = same ? prior.pending : true;
      const learned = same ? prior.learned : "[]";
      this.db
        .prepare(`insert into agent_studies(city,owner_did,bot_id,revision,state,learned,pending,updated_at) values(?,?,?,?,?,?,?,?)
        on conflict(city,owner_did,bot_id) do update set revision=excluded.revision,state=excluded.state,
        learned=excluded.learned,pending=excluded.pending,updated_at=case when ? then agent_studies.updated_at else excluded.updated_at end`)
        .run(city, owner, bot, revision, next, learned, Number(pending), now, Number(!!same && pending));
      return { revision, state: next, learned, pending, conflict: false };
    });
  }

  start(opts: ReviewOptions) {
    const { city, storage, now } = opts;
    let disposed = false,
      busy = false,
      version: string | undefined;
    const checks = new Map<string, boolean>();
    const checkVersion = () => {
      const latest = storage ? recapVersion(storage, city) : "offline";
      if (version !== latest) {
        this.db
          .prepare(`update agent_studies set pending=1,learned='[]' where city=? and pending=0
          and json_extract(state,'$.book.enabled') and json_array_length(state,'$.evidence')>0`)
          .run(city);
        checks.clear();
        version = latest;
      }
      return latest;
    };
    const active = () => !disposed && this.db.isOpen;
    const review = async (scope: Scope, expected: string) => {
      const current = this.read(scope);
      if (!current.pending) return;
      const { state, projects } = this.projectJobs(scope, parse(current.state));
      const visible: StudyEvidence[] = [];
      if (state.book.enabled && storage)
        for (const sample of state.evidence) {
          if (!active() || expected !== version) return;
          let allowed = checks.get(sample.job);
          if (allowed === undefined) {
            const source = this.store.recap(sample.job);
            allowed = !!source && (await recapStillPublic({ storage, city, now: now(), is: opts.is }, source));
            if (!active() || expected !== checkVersion()) return;
            if (checks.size >= MAX_CHECKS) checks.clear();
            checks.set(sample.job, allowed);
          }
          if (allowed) visible.push(sample);
        }
      if (!active() || expected !== checkVersion() || !opts.is(scope.owner, "coordinator")) return;
      const learned = state.book.areas.flatMap((area) =>
        studyLessons(
          area,
          visible.filter((item) => !projects.get(item.job) || projects.get(item.job) === area.id),
        ),
      );
      const next = JSON.stringify(state);
      const revision = next === current.state ? current.revision : randomBytes(16).toString("hex");
      this.db
        .prepare(`update agent_studies set state=?,revision=?,learned=?,pending=0
        where city=? and owner_did=? and bot_id=? and revision=? and pending=1`)
        .run(next, revision, JSON.stringify(learned), city, scope.owner, scope.bot, current.revision);
    };
    const tick = async () => {
      if (!active() || busy) return;
      busy = true;
      try {
        const expected = checkVersion();
        const due = this.db
          .prepare(
            "select owner_did,bot_id,revision from agent_studies where city=? and pending=1 and updated_at<=? order by updated_at limit ?",
          )
          .all(city, now() - INTERVAL_MS, BATCH_SIZE);
        for (const row of due) {
          if (!active()) return;
          const owner = String(row.owner_did),
            bot = String(row.bot_id);
          try {
            if (opts.is(owner, "coordinator")) {
              await review({ city, owner, bot }, expected);
              continue;
            }
          } catch {
            if (!active()) return;
            opts.onStudyError?.();
          }
          this.db
            .prepare("update agent_studies set updated_at=? where city=? and owner_did=? and bot_id=? and pending=1 and revision=?")
            .run(now() + RETRY_MS, city, owner, bot, String(row.revision));
        }
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => {
      void tick().catch(() => opts.onStudyError?.());
    }, INTERVAL_MS);
    timer.unref();
    return {
      checkVersion,
      dispose() {
        disposed = true;
        clearInterval(timer);
        checks.clear();
      },
    };
  }
}

export function applyReview(
  store: AgentStore,
  job: AgentJobRow,
  bot: string,
  review: NonNullable<ReturnType<typeof reviewCommand>>,
  promptSeq: number,
  prompt: string,
  at: number,
) {
  const event = store.eventsAfter(job.id, promptSeq - 1)[0];
  if (event?.seq !== promptSeq || event.kind !== "user" || asObject(JSON.parse(event.data))?.text !== prompt)
    throw new SvcFailure("conflict", "Send your request again.");
  const botScope = { city: job.city, owner: job.owner, bot };
  store.transaction(() => {
    store.studies.setReview(botScope, review.enabled, at);
    const receipt = { steps: job.stepsUsed, tokens: job.tokensUsed, verified: true } as const;
    store.appendEvent(job.id, "assistant", { ...receipt, text: review.reply, calls: 0 }, at);
    store.finishJob(job.id, { state: "done", ...receipt }, at, { text: review.reply, submittedEventSeq: promptSeq });
    if (!taskProject(job.clientId).projectId) store.upsertBotHead({ ...botScope, lastSummary: review.reply, updatedAt: at });
  });
}
