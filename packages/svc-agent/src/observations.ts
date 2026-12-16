import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { hashCommandInput } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import { eligiblePrompt } from "./personal-facts.ts";
import type { AgentMemoryRow, AgentStore } from "./store.ts";
import { privateTurn, taskProject } from "./turn-context.ts";

const topics = { habit: "Work habits", person: "People", goal: "Long-term goals", preference: "Preferences", writing: "Writing style" };
export type ObservationKind = keyof typeof topics;
export type PersonalScope = Pick<AgentMemoryRow, "city" | "owner" | "bot"> & { readonly project: string };
export type PersonalFact = {
  readonly kind: ObservationKind;
  readonly text: string;
  readonly replaces?: string;
  readonly repeated?: boolean;
};

interface Review {
  readonly job: string;
  readonly seq: number;
  readonly now: number;
  readonly revision: string;
  readonly facts: readonly PersonalFact[];
  readonly forget: readonly string[];
}

const MAX_VISIBLE = 64;
const MAX_PENDING = 32;
const MAX_PER_TURN = 8;
const scopeKey = ({ city, owner, bot, project }: PersonalScope) => [city, owner, bot, project];
const valid = (text: string) => text.length > 0 && text.length <= 240 && !/\p{Cc}|\p{Zl}|\p{Zp}/u.test(text);
const fingerprint = (text: string) => hashCommandInput({ text: text.normalize("NFC").toLowerCase().replace(/\s+/g, " ") });
const whereBot = "city=? and owner_did=? and bot_id=?";
const whereScope = `${whereBot} and project=?`;

function memory(row: Record<string, unknown>, titles?: ReadonlyMap<string, string>): AgentMemoryRow {
  const project = titles && row.project ? (titles.get(String(row.project)) ?? "Project") : undefined;
  return {
    id: String(row.id),
    city: String(row.city),
    owner: String(row.owner_did),
    bot: String(row.bot_id),
    topic: project ?? String(row.topic),
    text: String(row.text),
    updatedAt: Number(row.updated_at),
    origin: row.pinned ? "owner" : "agent",
    kind: project ? "project" : "profile",
    tainted: false,
  };
}

export class ObservationStore {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;
  constructor(db: DatabaseSync, store: AgentStore) {
    this.db = db;
    this.store = store;
    db.exec(`
      create table if not exists agent_observations (
        id text primary key, city text not null, owner_did text not null, bot_id text not null, project text not null,
        topic text not null, text text, fingerprint text not null, pinned integer not null default 0, updated_at integer not null,
        job text not null, seq integer not null, corroborating_job text, corroborating_seq integer,
        unique(city,owner_did,bot_id,project,fingerprint)
      ) strict;
      create index if not exists agent_observation_job on agent_observations(job);
      create index if not exists agent_observation_corroboration on agent_observations(corroborating_job);
      create table if not exists agent_observation_turns(job text primary key, seq integer not null) strict;
      create table if not exists agent_observation_revisions(
        city text not null, owner_did text not null, bot_id text not null, project text not null,
        revision text not null, primary key(city,owner_did,bot_id,project)
      ) strict;
      create trigger if not exists agent_observation_job_removed after delete on agent_jobs begin
        delete from agent_observation_turns where job=old.id;
        delete from agent_observations where job=old.id or corroborating_job=old.id;
      end;
      create trigger if not exists agent_observation_evidence after delete on agent_events when old.kind in ('user','steer') begin
        delete from agent_observations where (job=old.job_id and seq=old.seq)
          or (corroborating_job=old.job_id and corroborating_seq=old.seq);
      end;
      create trigger if not exists agent_observation_projects_removed after delete on agent_studies begin
        delete from agent_observations where city=old.city and owner_did=old.owner_did and bot_id=old.bot_id and project<>'';
      end;
      create trigger if not exists agent_observation_projects after update of state on agent_studies
      when json_extract(old.state,'$.book.areas') is not json_extract(new.state,'$.book.areas') begin
        delete from agent_observations where city=new.city and owner_did=new.owner_did and bot_id=new.bot_id
          and project<>'' and not exists(select 1 from json_each(new.state,'$.book.areas') where json_extract(value,'$.id')=project);
      end;
    `);
    for (const change of ["delete", "update"]) {
      db.exec(`create trigger if not exists agent_observation_${change} after ${change} on agent_observations begin
        insert into agent_observation_revisions values(old.city,old.owner_did,old.bot_id,old.project,lower(hex(randomblob(16))))
          on conflict(city,owner_did,bot_id,project) do update set revision=excluded.revision;
      end;`);
    }
  }

  revision(scope: PersonalScope): string {
    const row = this.db.prepare(`select revision from agent_observation_revisions where ${whereScope}`).get(...scopeKey(scope));
    return String(row?.revision ?? "");
  }

  private projectTitles(city: string, owner: string, bot: string) {
    const areas = this.db
      .prepare(`select json_extract(value,'$.id') as id, json_extract(value,'$.title') as title
      from agent_studies, json_each(state,'$.book.areas') where ${whereBot}`)
      .all(city, owner, bot);
    return new Map(areas.map((area) => [String(area.id), String(area.title)]));
  }

  count(city: string, owner: string, bot: string) {
    if (!this.db.isOpen) return 0;
    const row = this.db
      .prepare(`select count(*) as n from agent_observations where ${whereBot} and text is not null`)
      .get(city, owner, bot);
    return Number(row?.n ?? 0);
  }

  list(scope: PersonalScope): AgentMemoryRow[] {
    return this.all(scope.city, scope.owner, scope.bot, scope.project);
  }

  all(city: string, owner: string, bot: string, project?: string): AgentMemoryRow[] {
    if (!this.db.isOpen) return [];
    const rows = this.db
      .prepare(`select * from agent_observations where ${whereBot} and (? is null or project=?) and text is not null
       order by updated_at desc,rowid desc`)
      .all(city, owner, bot, project ?? null, project ?? null);
    const titles = project === undefined && rows.some((row) => row.project) ? this.projectTitles(city, owner, bot) : undefined;
    return rows.map((row) => memory(row, titles));
  }

  excluded(job: string, seq: number, text: string, hash = fingerprint(text)) {
    return !!this.db
      .prepare(`select 1 from agent_reflection_exclusions x left join agent_events e on e.job_id=x.source and e.seq=x.source_seq
        where x.job=? and x.seq=? and (x.fingerprint=? or trim(json_extract(e.payload_json,'$.text'),'。.!！ ')=trim(?,'。.!！ ')) limit 1`)
      .get(job, seq, hash, text);
  }

  record(scope: PersonalScope, review: Review): void {
    const { city, owner, bot, project } = scope;
    const { job, seq, now, facts, forget } = review;
    if (city === owner || !bot || !owner || !Number.isSafeInteger(seq) || seq < 1 || !(facts.length || forget.length)) return;
    this.store.transaction(() => {
      const source = this.db
        .prepare(`select j.client_id from agent_jobs j join agent_events e on e.job_id=j.id
        where j.id=? and e.seq=? and e.kind in ('user','steer') and j.city=? and j.owner_did=? and j.asker=? and j.bot_id=?
        and j.cap_cid is null and j.holder_did is null and j.queued_routine=0`)
        .get(job, seq, city, owner, owner, bot);
      if (!source || !privateTurn(String(source.client_id)) || (taskProject(String(source.client_id)).projectId ?? "") !== project) return;
      const accepted = this.db
        .prepare(`insert into agent_observation_turns values(?,?)
        on conflict(job) do update set seq=excluded.seq where excluded.seq>seq`)
        .run(job, seq);
      if (!accepted.changes || review.revision !== this.revision(scope)) return;
      if (
        project &&
        this.db
          .prepare(`select 1 from agent_studies where ${whereBot} and
        not exists(select 1 from json_each(state,'$.book.areas') where json_extract(value,'$.id')=?)`)
          .get(...scopeKey(scope))
      )
        return;
      const key = scopeKey(scope);
      const consumed = new Set<string>();
      for (const id of forget.slice(0, MAX_PER_TURN)) {
        const removed = this.db
          .prepare(`delete from agent_observations where ${whereScope} and id=? and pinned=0 returning fingerprint`)
          .get(...key, id);
        if (removed) consumed.add(String(removed.fingerprint));
      }
      for (const fact of facts.slice(0, MAX_PER_TURN)) {
        const text = fact.text.trim();
        if (!valid(text) || !Object.hasOwn(topics, fact.kind)) continue;
        const topic = topics[fact.kind];
        const hash = fingerprint(text);
        if (consumed.has(hash) || this.excluded(job, seq, text, hash)) continue;
        consumed.add(hash);
        const same = this.db
          .prepare(`select id,text,topic from agent_observations where ${whereScope} and fingerprint=?`)
          .get(...key, hash);
        if (fact.replaces !== undefined) {
          if (same || fact.repeated) continue;
          const previous = this.db
            .prepare(
              `select fingerprint from agent_observations where ${whereScope} and id=? and topic=? and pinned=0 and text is not null`,
            )
            .get(...key, fact.replaces, topic);
          if (!previous) continue;
          consumed.add(String(previous.fingerprint));
          this.db
            .prepare(`update agent_observations set text=?, fingerprint=?, updated_at=?, job=?, seq=?, corroborating_job=null, corroborating_seq=null
            where id=?`)
            .run(text, hash, now, job, seq, fact.replaces);
        } else if (same) {
          if (same.text === null && same.topic === topic) {
            this.db
              .prepare("update agent_observations set text=?, updated_at=?, corroborating_job=?, corroborating_seq=? where id=?")
              .run(text, now, job, seq, String(same.id));
          }
        } else {
          const id = `obs_${randomBytes(16).toString("hex")}`;
          this.db
            .prepare(`insert into agent_observations(id,city,owner_did,bot_id,project,topic,text,fingerprint,updated_at,job,seq)
            values(?,?,?,?,?,?,?,?,?,?,?)`)
            .run(id, ...key, topic, fact.repeated ? null : text, hash, now, job, seq);
        }
      }
      for (const pending of [0, 1]) {
        this.db
          .prepare(`delete from agent_observations where id in (select id from agent_observations where ${whereBot} and (text is null)=?
          order by pinned desc, updated_at desc, rowid desc limit -1 offset ?)`)
          .run(city, owner, bot, pending, pending ? MAX_PENDING : MAX_VISIBLE);
      }
    });
  }

  edit(city: string, owner: string, bot: string, id: string, value: string, now: number): AgentMemoryRow {
    const text = value.trim();
    if (!valid(text) || !eligiblePrompt(text)) throw new SvcFailure("bad", "Choose one short observation.");
    return this.store.transaction(() => {
      const row = this.db
        .prepare(`update or ignore agent_observations set text=?, fingerprint=?, pinned=1, updated_at=?
        where ${whereBot} and id=? and text is not null returning *`)
        .get(text, fingerprint(text), now, city, owner, bot, id);
      if (!row) throw new SvcFailure("conflict", "Refresh the list and choose a different observation.");
      return memory(row, row.project ? this.projectTitles(city, owner, bot) : undefined);
    });
  }

  remove(city: string, owner: string, bot: string, id: string): boolean {
    return Boolean(
      this.db.prepare(`delete from agent_observations where ${whereBot} and id=? and text is not null`).run(city, owner, bot, id).changes,
    );
  }
}
