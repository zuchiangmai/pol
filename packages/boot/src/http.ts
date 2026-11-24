// Small Node HTTP helpers shared by pol's host, devdir, city-index, garden, and upgrade.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { Readable } from "node:stream";

export interface Peer {
  /** The address of the direct peer, such as 127.0.0.1 or ::1; empty when the socket does not say. */
  readonly address: string;
}

export const CORS = { "access-control-allow-origin": "*" } as const;

export function problem(status: number, message: string): Response {
  return new Response(`${message}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
}

/** Thrown when a request body is larger than accepted; answered with 413. */
export class TooLarge extends Error {
  override name = "TooLarge";
}

export async function readLimited(req: Request, max: number): Promise<Uint8Array> {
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
