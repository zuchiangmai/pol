// The host's HTTP endpoints, as one fetch-style handler (Request → Response),
// so that the same code runs under Node, Bun or Deno. `listen` adapts it to
// node:http (@pol/boot/http).

import { DecodeError, NonceStore } from "@pol/zu";
import { Unauthorized, unauthorized } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { endpoints } from "./endpoints.ts";
import { CORS, type Endpoint, type HandlerOptions, problem, TooLarge } from "./respond.ts";

export { listen, type Peer } from "@pol/boot/http";
export type { HandlerOptions } from "./respond.ts";

export const WELL_KNOWN = "/.well-known/";

/** The endpoint for a name under /.well-known/, and what follows a prefix path. */
export function findEndpoint<E extends Pick<Endpoint, "path">>(list: Iterable<E>, name: string): { endpoint: E; rest: string } | undefined {
  for (const endpoint of list) {
    if (endpoint.path.endsWith("/") ? name.startsWith(endpoint.path) : name === endpoint.path) {
      return { endpoint, rest: endpoint.path.endsWith("/") ? name.slice(endpoint.path.length) : "" };
    }
  }
  return undefined;
}

export function createHandler(opts: HandlerOptions, list: readonly Endpoint[] = endpoints): (req: Request) => Promise<Response> {
  // One nonce store for the whole host, so a statement cannot be used twice across endpoints.
  // Set on the options themselves, not a copy: the host reads its options on every request.
  opts.nonces ??= new NonceStore();
  if (opts.live) opts.storage.bindLive(opts.live);
  if (opts.kept) opts.storage.onReleased(opts.kept);
  return async (req) => {
    const url = new URL(req.url);
    const hit = url.pathname.startsWith(WELL_KNOWN) ? findEndpoint(list, url.pathname.slice(WELL_KNOWN.length)) : undefined;
    if (!hit) return problem(404, "not found");
    const early = preflight(req, hit.endpoint.methods);
    if (early) return early;
    try {
      return await hit.endpoint.handle(req, hit.rest, opts);
    } catch (err) {
      return answerError(err);
    }
  };
}

/** The answer to OPTIONS and to a method the endpoint does not take; undefined when the request goes on. */
export function preflight(req: Request, methods: readonly string[]): Response | undefined {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS,
        "access-control-allow-methods": methods.join(", "),
        "access-control-allow-headers": "content-type, authorization",
      },
    });
  }
  if (!methods.includes(req.method)) return problem(405, "method not allowed");
  return undefined;
}

/** The answer for an error an endpoint threw; an error it does not know is thrown again. */
export function answerError(err: unknown): Response {
  if (err instanceof TooLarge) return problem(413, "request too large");
  if (err instanceof Unauthorized) return unauthorized(err);
  if (err instanceof BadRequest || err instanceof DecodeError) return problem(400, err.message);
  throw err;
}
