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
