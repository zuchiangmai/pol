// The host's HTTP endpoints, as one fetch-style handler (Request → Response),
// so that the same code runs under Node, Bun or Deno. `listen` adapts it to
// node:http.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { Readable } from "node:stream";
import { DecodeError, NonceStore } from "@pol/zu";
import { Unauthorized, unauthorized } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { endpoints } from "./endpoints.ts";
import { CORS, type Endpoint, type HandlerOptions, problem, TooLarge } from "./respond.ts";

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

/** Who a request came from, as the host's own socket sees it. Behind a proxy, this is the proxy. */
export interface Peer {
  /** The address of the direct peer, such as 127.0.0.1 or ::1; empty when the socket does not say. */
  readonly address: string;
}

function toRequest(msg: IncomingMessage, origin: string, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(msg.headers)) {
    if (Array.isArray(v)) for (const item of v) headers.append(k, item);
    else if (v !== undefined) headers.set(k, v);
  }
  const hasBody = msg.method !== "GET" && msg.method !== "HEAD" && msg.method !== "OPTIONS";
  return new Request(new URL(msg.url ?? "/", origin), {
    method: msg.method ?? "GET",
    headers,
    signal,
    ...(hasBody ? { body: Readable.toWeb(msg) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
  } as RequestInit);
}

/** How long to keep discarding a request body that was answered before it ended. */
const DISCARD_MS = 5_000;

/**
 * The handler answered before the request body ended, as when an upload is
 * refused. Discard the rest, as node:http does with a body nobody reads, so
 * that the client gets the answer instead of a reset connection and the
 * connection stays in step; give up after a few seconds.
 */
function discardRest(msg: IncomingMessage): void {
  msg.removeAllListeners("data");
  msg.resume();
  const timer = setTimeout(() => msg.destroy(), DISCARD_MS).unref();
  msg.once("end", () => clearTimeout(timer));
}

/**
 * Serves a handler with node:http. Port 0 picks a free port. The request's
 * signal is aborted once the connection is closed, so that an answer still
 * waiting (a long poll) learns that nobody is there to take it.
 */
export function listen(handler: (req: Request, peer: Peer) => Promise<Response>, port: number, host = "127.0.0.1"): Promise<Server> {
  const server = createServer(async (msg, res) => {
    const closed = new AbortController();
    res.once("close", () => closed.abort());
    try {
      const peer: Peer = { address: msg.socket.remoteAddress ?? "" };
      const response = await handler(toRequest(msg, `http://${msg.headers.host ?? `${host}:${port}`}`, closed.signal), peer);
      if (!msg.complete) discardRest(msg);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body) {
        res.end();
        return;
      }
      // Streamed, so that an answer that does not end (zu-live) reaches the client as it is written.
      const body = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
      res.on("close", () => body.destroy());
      body.pipe(res);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("internal error\n");
      console.error(err);
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
