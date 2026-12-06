import { unb64u } from "@pol/health-kit/account";
import { HEALTH_ATT_KEYS, HEALTH_BACKEND } from "@pol/health-kit/backend";
import { isEd25519Key } from "../sig.ts";
import type { LabKey } from "./proto/result.ts";

export interface HealthConfig {
  base: string;
  aud: string;
  labKeys: LabKey[];
  attKey: Uint8Array | null;
}

const hostOf = (base: string): string => new URL(base).host;
const keyOf = (b64: string | undefined): Uint8Array | null => {
  const k = b64 ? unb64u(b64.trim()) : null;
  return k && k.length === 32 ? k : null;
};
const make = (base: string, labKeys: LabKey[], att?: string): HealthConfig => ({ base, aud: hostOf(base), labKeys, attKey: keyOf(att) });

export const DEV: HealthConfig = make("http://localhost:8787", []);
export const PROD: HealthConfig | null = make(
  HEALTH_BACKEND,
  [{ key: "did:key:z6MkmpEvQWbkRbSWwtJyRbKK1qH4jCneVsuFt9knU8ZCdDsq", may: ["lab"] }],
  HEALTH_ATT_KEYS[HEALTH_BACKEND],
);

export const isConfigured = (c: HealthConfig | null): c is HealthConfig => !!c && c.labKeys.length > 0 && /^https?:\/\//.test(c.base);

export function envConfig(env: Record<string, string | undefined>): HealthConfig | null {
  const raw = env.VITE_HEALTH_BACKEND?.trim();
  if (!raw) return null;
  let base: string;
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return null;
    base = u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
  const labKeys: LabKey[] = [];
  for (const part of (env.VITE_HEALTH_LAB_KEYS ?? "").split(/[,;]/)) {
    if (!part.trim()) continue;
    const m = /^\s*(did:key:z[1-9A-HJ-NP-Za-km-z]+):((?:lab|room)(?:\+(?:lab|room))*)\s*$/.exec(part);
    if (!m || !isEd25519Key(m[1] as string)) {
      console.error(`VITE_HEALTH_LAB_KEYS 里有写坏的一项，健康应用按未配置处理：${part.trim().slice(0, 24)}…`);
      return null;
    }
    labKeys.push({ key: m[1] as string, may: [...new Set((m[2] as string).split("+"))] as LabKey["may"] });
  }
  return make(base, labKeys, env.VITE_HEALTH_ATT_KEY ?? HEALTH_ATT_KEYS[base]);
}

const seen = new Map<string, HealthConfig | null>();

export function healthConfig(dev: boolean, env: Record<string, string | undefined> = import.meta.env): HealthConfig | null {
  const k = `${dev}|${env.VITE_HEALTH_BACKEND ?? ""}|${env.VITE_HEALTH_LAB_KEYS ?? ""}|${env.VITE_HEALTH_ATT_KEY ?? ""}`;
  if (!seen.has(k)) seen.set(k, envConfig(env) ?? (dev ? DEV : PROD));
  return seen.get(k) ?? null;
}
