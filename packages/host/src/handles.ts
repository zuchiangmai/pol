import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDid, isHandle, normalizeHandle } from "@pol/zu";
import { CORS, type Endpoint, type HandlerOptions, problem } from "./respond.ts";

export class HandleTable {
  private readonly db: DatabaseSync;
  private readonly held = new Map<string, string>();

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

  /**
   * Answers `did` for `handle`, before the file, until the returned function is
   * called. One holder per handle: a second hold of the same handle throws.
   */
  hold(handle: string, did: string): () => void {
    if (!isHandle(handle)) throw new Error(`not a handle: ${handle}`);
    if (!isDid(did)) throw new Error(`not a DID: ${did}`);
    const h = normalizeHandle(handle);
    if (this.held.has(h)) throw new Error(`${h} is already held`);
    this.held.set(h, did);
    return () => {
      if (this.held.get(h) === did) this.held.delete(h);
    };
  }

  remove(handle: string): void {
    this.db.prepare("delete from handles where handle = ?").run(normalizeHandle(handle));
  }

  get(handle: string): string | undefined {
    const h = normalizeHandle(handle);
    const held = this.held.get(h);
    if (held !== undefined) return held;
    const row = this.db.prepare("select did from handles where handle = ?").get(h);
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
    return new Response(did, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
  },
};
