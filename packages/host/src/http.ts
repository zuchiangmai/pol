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

const WELL_KNOWN = "/.well-known/";

function find(list: readonly Endpoint[], name: string): { endpoint: Endpoint; rest: string } | undefined {
  for (const endpoint of list) {
    if (endpoint.path.endsWith("/") ? name.startsWith(endpoint.path) : name === endpoint.path) {
      return { endpoint, rest: endpoint.path.endsWith("/") ? name.slice(endpoint.path.length) : "" };
    }
  }
  return undefined;
}

export function createHandler(options: HandlerOptions, list: readonly Endpoint[] = endpoints): (req: Request) => Promise<Response> {
  // one nonce store for the whole host, so a statement cannot be used twice across endpoints
  const opts: HandlerOptions = { ...options, nonces: options.nonces ?? new NonceStore() };
  return async (req) => {
    const url = new URL(req.url);
    const hit = url.pathname.startsWith(WELL_KNOWN) ? find(list, url.pathname.slice(WELL_KNOWN.length)) : undefined;
    if (!hit) return problem(404, "not found");
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          "access-control-allow-methods": hit.endpoint.methods.join(", "),
          "access-control-allow-headers": "content-type, authorization",
        },
      });
    }
    if (!hit.endpoint.methods.includes(req.method)) return problem(405, "method not allowed");
    try {
      return await hit.endpoint.handle(req, hit.rest, opts);
    } catch (err) {
      if (err instanceof TooLarge) return problem(413, "request too large");
      if (err instanceof Unauthorized) return unauthorized(err);
      if (err instanceof BadRequest || err instanceof DecodeError) return problem(400, err.message);
      throw err;
    }
  };
}

function toRequest(msg: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(msg.headers)) {
    if (Array.isArray(v)) for (const item of v) headers.append(k, item);
    else if (v !== undefined) headers.set(k, v);
  }
  const hasBody = msg.method !== "GET" && msg.method !== "HEAD" && msg.method !== "OPTIONS";
  return new Request(new URL(msg.url ?? "/", origin), {
    method: msg.method ?? "GET",
    headers,
    ...(hasBody ? { body: Readable.toWeb(msg) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
  } as RequestInit);
}

/** Serves a handler with node:http. Port 0 picks a free port. */
export function listen(handler: (req: Request) => Promise<Response>, port: number, host = "127.0.0.1"): Promise<Server> {
  const server = createServer(async (msg, res) => {
    try {
      const response = await handler(toRequest(msg, `http://${msg.headers.host ?? `${host}:${port}`}`));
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
