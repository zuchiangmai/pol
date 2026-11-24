// Every way health talks to a server, in one place: the health backend
// (lib/health/config.ts PROD, in a development build too; pol runs none of
// its own), as V0.2 did (owner, 2026-11-20: keep the original API, no relay on
// pol's host). VITE_HEALTH_BACKEND moves it for local work. The backend
// answers a page only from an origin in its CORS list.
//
// What goes there, by call:
// - POST /h/1/key (pol-keys.ts): the person's X25519 public key, in an
//   envelope signed as the person (protocol 0.1, 3.1).
// - GET /h/1/inbox/<pk> (lib/health/inbox.ts): results sealed to that key.
// - POST /h/1/self (self-flow.ts): a six-digit code for a device.
// - POST /h/1/seca, GET /h/1/seca/... (seca-self-flow.ts): a body-composition
//   scan at a seca device, and its sealed result and report.
// - POST /h/1/whoop/token, GET /h/1/whoop/... (whoop/sync.ts): the WHOOP
//   relay, carrying the person's own WHOOP client id, secret and tokens.
// - GET /h/1/models/<sha256> (ocr/models.ts): the lab-report reader's model
//   files (public, checked by hash).
// - POST /h/1/lan/<rid>, GET /h/1/lan/<rid> (sync/browser.ts): LAN sync's
//   signalling relay, unauthenticated: sealed offers and answers between the
//   person's own devices under a rid the backend can't tie to an account.
// The POSTs are signed envelopes (api.detach); none carries a health value
// except the seca profile (birth month, sex, ethnicity), which the scan needs.

import { envConfig, type HealthConfig, PROD } from "./health/config.ts";
import type { Net } from "./health/proto/request.ts";

/** The health backend is not configured in this build. */
export class NoService extends Error {
  override name = "NoService";
  constructor() {
    super("the health backend is not configured");
  }
}

/** The health backend with what goes with it: its host (aud) and the labs' keys its results are signed with. */
export function v02Config(env: Record<string, string | undefined> = import.meta.env): HealthConfig | null {
  return envConfig(env) ?? PROD;
}

/** The health backend's base URL; empty when none is configured. */
export function v02Backend(env: Record<string, string | undefined> = import.meta.env): string {
  return v02Config(env)?.base ?? "";
}

/** Where the reader's model files come from (ocr-flow.ts treats empty as "not configured" and never fetches). */
export function modelBase(): string {
  return v02Backend();
}

/** A Net (proto/request.ts) that reaches the health backend; with none configured, every call fails with NoService. */
export function backendNet(env: Record<string, string | undefined> = import.meta.env): Net {
  const c = v02Config(env);
  if (!c?.base) return { base: "", aud: "", fetch: () => Promise.reject(new NoService()) };
  return { fetch: (input, init) => fetch(input, init), base: c.base, aud: c.aud };
}

/** The Net the health screens use. */
export const net: Net = backendNet();
