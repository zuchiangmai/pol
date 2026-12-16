import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { parseAssistantRoster } from "@pol/app-kit";
import { type CallContext, SvcFailure } from "@pol/svc-kit";
import { requirePersonalBotOwner } from "./roles.ts";
import type { AgentStore } from "./store.ts";

type Scope = { city: string; owner: string };

export function rosterScope(city: string, ctx: CallContext, isCoordinator: (did: string) => boolean): Scope {
  if (!ctx.asker || ctx.to !== city || ctx.holder !== undefined || ctx.cap !== undefined) throw new SvcFailure("deny");
  return { city, owner: requirePersonalBotOwner(city, ctx.asker, undefined, isCoordinator) };
}

export class RosterStore {
  private readonly db: DatabaseSync;
  private readonly store: AgentStore;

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
    if (
      typeof base !== "string" ||
      (base && !/^[a-f0-9]{32}$/.test(base)) ||
      typeof state !== "string" ||
      Buffer.byteLength(state) > 1_048_576 ||
      !parseAssistantRoster(state)
    )
      throw new SvcFailure("bad", "Check the assistant list.");
    return this.store.transaction(() => {
      const prior = this.read(scope);
      if (prior.revision !== base) return { ...prior, conflict: true };
      if (prior.state === state) return prior;
      const revision = randomBytes(16).toString("hex");
      this.db
        .prepare(`insert into agent_rosters(city,owner_did,revision,state) values(?,?,?,?)
        on conflict(city,owner_did) do update set revision=excluded.revision,state=excluded.state`)
        .run(scope.city, scope.owner, revision, state);
      return { revision, state, conflict: false };
    });
  }
}
