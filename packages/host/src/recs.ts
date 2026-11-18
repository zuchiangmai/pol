// GET and POST /.well-known/zu-recs: queries (specs/query.md) and delivery (specs/record.md).

import { decode } from "@pol/zu";
import { deliver } from "./deliver.ts";
import { parseQuery, query } from "./query.ts";
import { drisl, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";

export const recs: Endpoint<
  Pick<
    HandlerOptions,
    "storage" | "keys" | "live" | "dev" | "accepts" | "check" | "kept" | "maxHeaderBytes" | "maxBodyBytes" | "maxRequestBytes" | "maxN"
  >
> = {
  path: "zu-recs",
  methods: ["GET", "POST"],
  async handle(req, _rest, opts) {
    if (req.method === "GET") return drisl(query(opts.storage, parseQuery(new URL(req.url).searchParams), opts));
    if (req.method === "POST") {
      const bytes = await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024);
      return drisl({ stat: await deliver(opts, decode(bytes)) });
    }
    return problem(405, "method not allowed");
  },
};
