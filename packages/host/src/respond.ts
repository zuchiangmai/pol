// What every endpoint of the host shares: answers in DRISL, plain-text
// problems, CORS open, and reading a request body within a limit.

import type { NonceStore } from "@pol/zu";
import { encode, type ValueMap } from "@pol/zu";
import type { HostOptions } from "./deliver.ts";
import type { DiffOptions } from "./diff.ts";
import type { HandleTable } from "./handles.ts";
import type { LogOptions } from "./pol-log.ts";
import type { QueryOptions } from "./query.ts";
import type { Relay } from "./relay.ts";
import type { Services } from "./svc.ts";

export interface HandlerOptions extends HostOptions, QueryOptions, DiffOptions, LogOptions {
  /** The largest request body accepted, in bytes. Default 8 MiB. */
  maxRequestBytes?: number;
  /** How often zu-live sends a comment while it has no event. Default 15 seconds. */
  liveHeartbeatMs?: number;
  /** The handles this host confirms at /.well-known/zu-did. */
  handles?: HandleTable;
  /** Nonces of accepted authentication statements. One store for the whole host. */
  nonces?: NonceStore;
  /** Other origins this host answers under, for the `aud` of statements. */
  origins?: readonly string[];
  /** The services this host has loaded, for each city (specs/svc.md). */
  services?: Services;
  /** The login relay; without it, zu-relay answers 404. */
  relay?: Relay;
  /** The https URL of the login page this host names at zu-login. */
  loginPage?: string;
}

/** One endpoint under /.well-known/, typed by the options it reads. */
export interface Endpoint<O extends object = HandlerOptions> {
  /** The name after /.well-known/, such as "zu-recs"; with a trailing "/" it is a prefix, such as "zu-blob/". */
  path: string;
  methods: readonly string[];
  /** `rest` is what follows a prefix path, such as the CID in zu-blob/<cid>; empty otherwise. */
  handle(req: Request, rest: string, opts: O): Promise<Response>;
}

/** DRISL is CBOR; the specifications name no media type of their own. */
export const CBOR = "application/cbor";

export const CORS = { "access-control-allow-origin": "*" } as const;

export function drisl(value: ValueMap, status = 200): Response {
  // slice(): a copy on a plain ArrayBuffer, which is what a Response body takes
  return new Response(encode(value).slice(), { status, headers: { "content-type": CBOR, ...CORS } });
}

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
