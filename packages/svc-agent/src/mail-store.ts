import type { DatabaseSync } from "node:sqlite";
import type { AgentMail } from "@pol/contract/svc/agent";

export type Letter = Omit<AgentMail, "answer" | "createdAt" | "updatedAt"> & {
  city: string;
  createdAt: number;
  updatedAt: number;
  origin: string;
  target: string;
  digest: string;
  delivered: boolean;
  originJob?: string;
};

const open = "json_extract(body,'$.state') in ('draft','pending','running')";

export class MailStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`create table if not exists agent_mail(
      city text not null, id text not null, sender text not null, recipient text not null,
      updated_at integer not null, body text not null, primary key(city,id)
    ) strict;
    create index if not exists agent_sent on agent_mail(city,sender,updated_at);
    create index if not exists agent_received on agent_mail(city,recipient,updated_at);
    create index if not exists agent_mail_pair on agent_mail(city,sender,recipient) where ${open};
    create index if not exists agent_mail_outbox on agent_mail(city,sender,json_extract(body,'$.originJob'),updated_at);`);
  }

  read(city: string, owner: string, id: string): Letter | undefined {
    const row = this.db
      .prepare("select body from agent_mail where city=? and id=? and (sender=? or recipient=?)")
      .get(city, id, owner, owner);
    return row ? JSON.parse(String(row.body)) : undefined;
  }

  private rows(where: string, args: string[], limit: number): Letter[] {
    return this.db
      .prepare(`select body from agent_mail where ${where} order by updated_at desc,id desc limit ?`)
      .all(...args, limit)
      .map((row) => JSON.parse(String(row.body)));
  }

  list(city: string, owner: string, active: boolean) {
    return this.rows(`city=? and (sender=? or recipient=?) and ${active ? open : `not (${open})`}`, [city, owner, owner], active ? -1 : 32);
  }

  requests(city: string, from: string, to: string) {
    return this.rows(`city=? and sender=? and recipient=? and ${open}`, [city, from, to], -1);
  }

  outbox(city: string, owner: string, job: string, id?: string) {
    const where = "city=? and sender=? and json_extract(body,'$.originJob')=?";
    return id ? this.rows(`${where} and id=?`, [city, owner, job, id], 1) : this.rows(where, [city, owner, job], 12);
  }

  save(m: Letter) {
    this.db
      .prepare(`insert into agent_mail(city,id,sender,recipient,updated_at,body) values (?,?,?,?,?,?)
      on conflict(city,id) do update set recipient=excluded.recipient,updated_at=excluded.updated_at,body=excluded.body`)
      .run(m.city, m.id, m.from, m.delivered ? m.to : "", m.updatedAt, JSON.stringify(m));
  }
}
