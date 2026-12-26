import type { KeyStore } from "../lib/health/store/keys.ts";
import { publicKey } from "./station-flow.ts";

export const DEVICE = /^[a-z0-9-]{1,64}$/;

export function deviceOf(sub: string): string | null {
  const m = /^d\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

export function secaDeviceOf(sub: string): string | null {
  const m = /^s\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

export function roomDeviceOf(sub: string): string | null {
  const m = /^room\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

const PRINTED = "https://zuchiangmai.com";

export function scanTarget(text: string, here: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.origin !== new URL(here).origin && u.origin !== PRINTED) return null;
  const m = /^\/health\/([sd])\/([^/]+)\/?$/.exec(u.pathname);
  return m && DEVICE.test(m[2] as string) ? `health/${m[1]}/${m[2]}` : null;
}

type SelfCode = { ok: true; code: string; until: number } | { ok: false; code: string };

export async function requestSelfCode(keys: Pick<KeyStore, "registeredPk" | "register" | "post">, device: string): Promise<SelfCode> {
  if (!DEVICE.test(device)) return { ok: false, code: "gone" };
  const pk = await publicKey(keys);
  if (!pk.ok) return pk;
  const r = await keys.post<{ code?: unknown; until?: unknown }>(
    "/h/1/self",
    "health/self",
    { device, pk: pk.pk },
    { retryOn: ["unknown"] },
  );
  if (!r.ok) return r;
  const { code, until } = r.body;
  if (typeof code !== "string" || !/^\d{6}$/.test(code) || typeof until !== "number") return { ok: false, code: "server" };
  return { ok: true, code, until };
}

export type DeviceKind =
  | { ok: true; kind: "seca" | "lab" | "bike" | "dynamo"; name: string }
  | { ok: true; kind: "room"; name: string; tz: string | null; sides: ("left" | "right")[] }
  | { ok: true; kind: "forcedecks"; name: string; state: "available" | "in_use" | "unavailable" | null; since: number | null }
  | { ok: false; code: "gone" | "network" | "server" | "slow" };
