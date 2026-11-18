// GET and HEAD /.well-known/rasl/<cid>: content by its CID, as RASL asks
// (specs/retrieval.md, "Serving Content"; https://dasl.ing/rasl.html).
//
// This host serves the blobs it holds. DRISL blocks are answered 404:
// retrieval.md leaves open whether a host must serve its content over RASL,
// and bodies are given out with their records by queries (specs/query.md).

import { Readable } from "node:stream";
import { Cid, RAW } from "@pol/zu";
import { openBlob } from "./blobs.ts";
import { CORS, type Endpoint, type HandlerOptions, problem } from "./respond.ts";

/**
 * The bytes are whatever someone uploaded, so they must never be read as a page
 * of this origin: the media type is always octet-stream, never sniffed, and
 * anything a browser renders anyway is sandboxed with nothing allowed
 * (retrieval.md, "Security and Privacy Considerations"). No caching headers:
 * once the records are removed the host stops serving the file, and a long
 * cache would keep serving it.
 */
export const SAFE_HEADERS = {
  "content-type": "application/octet-stream",
  "content-security-policy": "default-src 'none'; sandbox",
  "x-content-type-options": "nosniff",
} as const;

export const rasl: Endpoint<Pick<HandlerOptions, "storage">> = {
  path: "rasl/",
  methods: ["GET", "HEAD"],
  async handle(req, rest, opts) {
    let cid: Cid;
    try {
      cid = Cid.parse(rest);
    } catch {
      return problem(400, "not a CID");
    }
    const held = cid.codec === RAW ? await openBlob(opts.storage.root, cid) : undefined;
    if (!held) return problem(404, "not found");
    const headers = { ...SAFE_HEADERS, ...CORS, "content-length": String(held.size) };
    if (req.method === "HEAD") {
      await held.file.close();
      return new Response(null, { status: 200, headers });
    }
    // The open handle keeps the bytes readable even if the blob is discarded meanwhile.
    const body = Readable.toWeb(held.file.createReadStream()) as ReadableStream<Uint8Array>;
    return new Response(body, { status: 200, headers });
  },
};
