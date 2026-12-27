import { envConfig, type HealthConfig, PROD } from "./health/config.ts";
import type { Net } from "./health/proto/request.ts";
import { timedFetch } from "./limits.ts";

export class NoService extends Error {
  override name = "NoService";
  constructor() {
    super("the health backend is not configured");
  }
}

export function v02Config(env: Record<string, string | undefined> = import.meta.env): HealthConfig | null {
  return envConfig(env) ?? PROD;
}

export function v02Backend(env: Record<string, string | undefined> = import.meta.env): string {
  return v02Config(env)?.base ?? "";
}

export function backendNet(env: Record<string, string | undefined> = import.meta.env): Net {
  const c = v02Config(env);
  if (!c?.base) return { base: "", aud: "", fetch: () => Promise.reject(new NoService()) };
  return { fetch: timedFetch, base: c.base, aud: c.aud };
}

export const net: Net = backendNet();
