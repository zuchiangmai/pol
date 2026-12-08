import { Cid, DRISL, decode, decodeHeader, type Header, NonceStore, type Value, type ValueMap } from "@pol/zu";
import { askingDid, isPrivateType, Unauthorized } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { drisl, type Endpoint, type HandlerOptions, readLimited } from "./respond.ts";

export const MAX_PACK_CIDS = 500;

function isMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

export function readPackRequest(value: Value): Cid[] {
  if (!isMap(value) || !Array.isArray(value.cids)) throw new BadRequest("a pack request is a map with a list `cids`");
  if (value.cids.length > MAX_PACK_CIDS) throw new BadRequest(`a pack request takes at most ${MAX_PACK_CIDS} CIDs`);
  const seen = new Set<string>();
  const out: Cid[] = [];
  for (const item of value.cids) {
    let cid: Cid;
    if (item instanceof Cid) {
      cid = item;
    } else if (typeof item === "string") {
      try {
        cid = Cid.parse(item);
      } catch {
        throw new BadRequest("`cids` must hold CIDs");
      }
    } else {
      throw new BadRequest("`cids` must hold CIDs");
    }
    const id = cid.toString();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(cid);
  }
  return out;
}

export const pack: Endpoint<Pick<HandlerOptions, "storage" | "keys" | "nonces" | "origins" | "dev" | "maxRequestBytes">> = {
  path: "zu-pack",
  methods: ["POST"],
  async handle(req, _rest, opts) {
    const bytes = await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024);
    const cids = readPackRequest(decode(bytes));
    let callerDid: string | undefined;
    if (req.headers.has("authorization")) {
      const keys = opts.keys;
      if (!keys) throw new Unauthorized("this request needs an authentication statement");
      opts.nonces ??= new NonceStore();
      callerDid = await askingDid(req, {
        isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub),
        nonces: opts.nonces,
        ...(opts.origins ? { origins: opts.origins } : {}),
        ...(opts.dev ? { dev: true } : {}),
      });
    }
    opts.storage.releaseHeldBack();
    const recs: Header[] = [];
    const blocks: ValueMap = {};
    for (const cid of cids) {
      if (cid.codec !== DRISL) continue;
      const row = opts.storage.catalog.packRow(cid);
      if (!row) continue;
      const header = decodeHeader(row.header);
      if (typeof header === "string") throw new Error(`stored header no longer decodes: ${header}`);
      if (isPrivateType(header.type) && callerDid !== header.by) continue;
      recs.push(header);
      if (header.body !== null && row.body !== null) {
        const bodyId = header.body.toString();
        if (!Object.hasOwn(blocks, bodyId)) blocks[bodyId] = decode(row.body);
      }
    }
    return drisl({ recs, blocks });
  },
};
