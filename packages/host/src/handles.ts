// GET /.well-known/zu-did (specs/map.md, HTTPS well-known method): the host
// confirms the handles it issues. Which handle names which DID is kept in one
// SQLite file next to the people's folders; who may take a handle is the
// city's rule, decided elsewhere (zumind 0099-0101), so this table is only set
// by the host's own code for now.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDid, isHandle, normalizeHandle } from "@pol/zu";
import { CORS, type Endpoint, type HandlerOptions, problem } from "./respond.ts";

export class HandleTable {
  private readonly db: DatabaseSync;

  constructor(root: string) {
    mkdirSync(root, { recursive: true });
    this.db = new DatabaseSync(join(root, "handles.sqlite"));
    this.db.exec("create table if not exists handles (handle text primary key, did text not null) strict");
  }

  set(handle: string, did: string): void {
    if (!isHandle(handle)) throw new Error(`not a handle: ${handle}`);
    if (!isDid(did)) throw new Error(`not a DID: ${did}`);
    this.db
      .prepare("insert into handles (handle, did) values (?, ?) on conflict (handle) do update set did = excluded.did")
      .run(normalizeHandle(handle), did);
  }

  remove(handle: string): void {
    this.db.prepare("delete from handles where handle = ?").run(normalizeHandle(handle));
  }

  get(handle: string): string | undefined {
    const row = this.db.prepare("select did from handles where handle = ?").get(normalizeHandle(handle));
    return row ? String(row.did) : undefined;
  }

  close(): void {
    this.db.close();
  }
}

export const zuDid: Endpoint<Pick<HandlerOptions, "handles">> = {
  path: "zu-did",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const hostname = new URL(req.url).hostname;
    const did = opts.handles?.get(hostname);
    if (!did) return problem(404, "no handle here");
    // the DID alone, no prefix or wrapper; readable from other origins
    return new Response(did, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
  },
};
