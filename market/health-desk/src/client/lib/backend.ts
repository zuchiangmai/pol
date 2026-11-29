import { HEALTH_BACKEND } from "@pol/health-kit/backend";
import type { Net } from "./desk.ts";

function backendBase(env: Record<string, string | undefined> = import.meta.env): string {
  const raw = env.VITE_HEALTH_BACKEND?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (/^https?:$/.test(u.protocol)) return u.origin + u.pathname.replace(/\/+$/, "");
    } catch {}
  }
  return HEALTH_BACKEND;
}

export function backendNet(env: Record<string, string | undefined> = import.meta.env): Net {
  const base = backendBase(env);
  return { base, aud: new URL(base).host, fetch: (input, init) => fetch(input, init) };
}
