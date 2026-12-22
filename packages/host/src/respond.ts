import { CORS as BASE_CORS, problem, readLimited, TooLarge } from "@pol/boot/http";
import type { NonceStore } from "@pol/zu";
import { encode, type ValueMap } from "@pol/zu";

export { problem, readLimited, TooLarge };

export const CORS: {
  readonly "access-control-allow-origin": "*";
  readonly "access-control-expose-headers": "x-zu-svc-missing";
} = {
  ...BASE_CORS,
  "access-control-expose-headers": "x-zu-svc-missing",
};

import type { HostOptions } from "./deliver.ts";
import type { DiffOptions } from "./diff.ts";
import type { HandleTable } from "./handles.ts";
import type { LiveOptions } from "./live.ts";
import type { QueryOptions } from "./query.ts";
import type { Relay } from "./relay.ts";
import type { Services } from "./svc.ts";

export interface HandlerOptions extends HostOptions, QueryOptions, DiffOptions, LiveOptions {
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

export interface Endpoint<O extends object = HandlerOptions> {
  path: string;
  methods: readonly string[];
  handle(req: Request, rest: string, opts: O): Promise<Response>;
}

export const CBOR = "application/cbor";

export function drisl(value: ValueMap, status = 200): Response {
  return new Response(encode(value).slice(), { status, headers: { "content-type": CBOR, ...CORS } });
}
