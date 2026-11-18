// PUT /.well-known/zu-blob/<cid>: giving a host a file (specs/blob.md, "Uploading").
// The request carries no authentication; the record that refers to the file
// says whose it is, and the CID fixes the bytes.

import { Cid, RAW } from "@pol/zu";
import { putBlob } from "./blobs.ts";
import { CORS, type Endpoint, type HandlerOptions, problem } from "./respond.ts";

/** The CID in the path, if it is one with the raw codec, which every blob has (specs/data-model.md). */
export function rawCid(text: string): Cid | undefined {
  try {
    const cid = Cid.parse(text);
    return cid.codec === RAW ? cid : undefined;
  } catch {
    return undefined;
  }
}

export const upload: Endpoint<Pick<HandlerOptions, "storage" | "keys" | "maxBlobBytes" | "maxBlobTotalBytes">> = {
  path: "zu-blob/",
  methods: ["PUT"],
  async handle(req, rest, opts) {
    const cid = rawCid(rest);
    if (!cid) return problem(400, "not a CID with the raw codec");
    const length = req.headers.get("content-length");
    const declared = length !== null && /^[0-9]{1,15}$/.test(length) ? Number(length) : undefined;
    switch (await putBlob(opts, cid, req.body, declared)) {
      // HTTP's own words for PUT (RFC 9110, section 9.3.4): 201 when the blob is
      // new, 204 when it was held already and nothing changed.
      case "stored":
        return new Response(null, { status: 201, headers: CORS });
      case "held":
        return new Response(null, { status: 204, headers: CORS });
      case "unreferred":
        return problem(403, "no record this host holds refers to this blob");
      case "mismatch":
        return problem(400, "the bytes are not the CID in the path");
      case "big":
        return problem(413, "the blob is larger than this host accepts, or than its records state");
      case "full":
        return problem(413, "the allowance of the individual whose records refer to this blob is used up");
    }
  },
};
