import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const LEASE_MS = 600_000;
const RETRY_COOLDOWN_MS = 600_000;

interface Part {
  readonly stage: string;
  readonly input: string;
  readonly start: number;
  readonly end: number;
}

export class ManuscriptStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      create table if not exists agent_manuscripts (
        city text not null, deck text not null, source text not null,
        owner text unique, lease_until integer not null,
        failed_stage text, failures integer not null default 0, retry_at integer not null default 0,
        primary key(city, deck)
      );
      create table if not exists agent_manuscript_parts (
        city text not null, deck text not null, stage text not null, input text not null,
        source_start integer not null, source_end integer not null, article text not null,
        primary key(city, deck, stage)
      );
      create table if not exists agent_manuscript_writes (
        city text not null, deck text not null, lang text not null, source text not null,
        file text not null, receipt text,
        primary key(city, deck, lang)
      );
    `);
  }

  claim({ city, deck, source, now }: { city: string; deck: string; source: string; now: () => number }) {
    const db = this.db;
    const owner = randomUUID();
    const at = now();
    const result = db
      .prepare(`
      insert into agent_manuscripts (city,deck,source,owner,lease_until) values(?,?,?,?,?)
      on conflict(city,deck) do update set
        source=excluded.source, owner=excluded.owner, lease_until=excluded.lease_until, retry_at=0,
        failures=case when source=excluded.source then failures else 0 end
      where lease_until<=? and (source<>excluded.source or retry_at<=?)
    `)
      .run(city, deck, source, owner, at + LEASE_MS, at, at);
    if (!result.changes) return;
    let stage = "prepare";
    const save = db.prepare(`
      insert into agent_manuscript_parts (city, deck, stage, input, source_start, source_end, article)
        select city, deck, ?, ?, ?, ?, ? from agent_manuscripts where owner=?
      on conflict(city,deck,stage) do update set
        input=excluded.input, source_start=excluded.source_start, source_end=excluded.source_end, article=excluded.article
    `);
    const load = db.prepare(`
      select article from agent_manuscript_parts where city=? and deck=? and stage=? and input=? and source_start=? and source_end=?
    `);
    const renew = db.prepare("update agent_manuscripts set lease_until=? where owner=? and lease_until>?");
    return {
      renew() {
        const at = now();
        return db.isOpen && Boolean(renew.run(at + LEASE_MS, owner, at).changes);
      },
      load(part: Part): string | undefined {
        stage = part.stage;
        const value = load.get(city, deck, part.stage, part.input, part.start, part.end)?.article;
        return typeof value === "string" ? value : undefined;
      },
      save(part: Part, article: string) {
        if (!save.run(part.stage, part.input, part.start, part.end, article, owner).changes) throw new Error("Manuscript claim expired");
      },
      reconcile(lang: string, file?: string, receipt?: string): boolean {
        const intent = db
          .prepare("select source, file, receipt from agent_manuscript_writes where city=? and deck=? and lang=?")
          .get(city, deck, lang);
        if (!intent) return true;
        if (source !== intent.source || !receipt || !file || file !== intent.file) return false;
        if (!intent.receipt) {
          db.prepare("update agent_manuscript_writes set receipt=? where city=? and deck=? and lang=? and file=?").run(
            receipt,
            city,
            deck,
            lang,
            file,
          );
        }
        return true;
      },
      beginWrite(lang: string, file: string) {
        stage = `publish:${lang}`;
        const intent = db
          .prepare(`
          insert into agent_manuscript_writes(city,deck,lang,source,file)
          select city,deck,?,source,? from agent_manuscripts where owner=? on conflict do nothing
        `)
          .run(lang, file, owner);
        if (!intent.changes) throw new Error("Manuscript publication needs reconciliation");
      },
      rejectWrite(lang: string) {
        db.prepare(
          "delete from agent_manuscript_writes where city=? and deck=? and lang=? and receipt is null and exists(select 1 from agent_manuscripts where owner=?)",
        ).run(city, deck, lang, owner);
      },
      release(outcome: "failed" | "stopped" | "done") {
        if (!db.isOpen) return;
        if (outcome === "failed") {
          db.prepare(`
            update agent_manuscripts set owner=null, lease_until=0, failed_stage=?,
              failures=case when failed_stage=? then failures+1 else 1 end,
              retry_at=case when failed_stage=? and failures>=1 then ? else 0 end
            where owner=?
          `).run(stage, stage, stage, now() + RETRY_COOLDOWN_MS, owner);
        } else {
          if (outcome === "done")
            db.prepare(
              "delete from agent_manuscript_parts where city=? and deck=? and exists(select 1 from agent_manuscripts where owner=?)",
            ).run(city, deck, owner);
          db.prepare("update agent_manuscripts set owner=null, lease_until=0 where owner=?").run(owner);
        }
      },
    };
  }
}

export type ManuscriptClaim = NonNullable<ReturnType<ManuscriptStore["claim"]>>;
