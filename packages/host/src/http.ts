// The host's HTTP endpoints, as one fetch-style handler (Request → Response),
// so that the same code runs under Node, Bun or Deno. `listen` adapts it to
// node:http.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { Readable } from "node:stream";
import { DecodeError, decode, encode, type ValueMap } from "@pol/zu";
import { BadRequest, deliver, type HostOptions } from "./deliver.ts";
import { parseQuery, type QueryOptions, query } from "./query.ts";

export interface HandlerOptions extends HostOptions, QueryOptions {
  /** The largest request body accepted, in bytes. Default 8 MiB. */
  maxRequestBytes?: number;
}

/** DRISL is CBOR; the specifications name no media type of their own. */
const CBOR = "application/cbor";

const CORS = { "access-control-allow-origin": "*" };

function drisl(value: ValueMap, status = 200): Response {
  // slice(): a copy on a plain ArrayBuffer, which is what a Response body takes
  return new Response(encode(value).slice(), { status, headers: { "content-type": CBOR, ...CORS } });
}

function problem(status: number, message: string): Response {
  return new Response(`${message}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
}

class TooLarge extends Error {}

async function readLimited(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) throw new TooLarge();
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function createHandler(opts: HandlerOptions): (req: Request) => Promise<Response> {
  const maxRequest = opts.maxRequestBytes ?? 8 * 1024 * 1024;
  return async (req) => {
    const url = new URL(req.url);
    if (url.pathname !== "/.well-known/zu-recs") return problem(404, "not found");
    try {
      if (req.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: { ...CORS, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type" },
        });
      }
      if (req.method === "GET") {
        return drisl(query(opts.storage, parseQuery(url.searchParams), opts));
      }
      if (req.method === "POST") {
        const bytes = await readLimited(req, maxRequest);
        const stat = await deliver(opts, decode(bytes));
        return drisl({ stat });
      }
      return problem(405, "method not allowed");
    } catch (err) {
      if (err instanceof TooLarge) return problem(413, "request too large");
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
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("internal error\n");
      console.error(err);
    }
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
