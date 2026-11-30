import type { KeyStore } from "./lib/health/store/keys.ts";

export const DEVICE = /^[a-z0-9-]{1,64}$/;

/** 地址里应用名后面那一截（`d/<设备>`）→ 设备 id。不是设备页或写法不对是 null */
export function deviceOf(sub: string): string | null {
  const m = /^d\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

/** `s/<设备>`（seca mBCA Pro 自助检测页）→ 设备 id */
export function secaDeviceOf(sub: string): string | null {
  const m = /^s\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

/** `room/<设备>` (the testing room's screen for a bike) → the device id */
export function roomDeviceOf(sub: string): string | null {
  const m = /^room\/([^/]+)\/?$/.exec(sub);
  return m && DEVICE.test(m[1] as string) ? (m[1] as string) : null;
}

/** 扫到的文字 → 设备 id：必须是本站的 `<prefix><设备>`（prefix 是 publicUrl("/health/d/")）。查询串和锚点不算 */
export function deviceFromScan(text: string, prefix: string): string | null {
  const t = text.trim();
  if (!t.startsWith(prefix)) return null;
  const rest = t
    .slice(prefix.length)
    .replace(/[?#].*$/, "")
    .replace(/\/$/, "");
  return DEVICE.test(rest) ? rest : null;
}

type SelfCode = { ok: true; code: string; until: number } | { ok: false; code: string };

export async function requestSelfCode(keys: Pick<KeyStore, "registeredPk" | "register" | "post">, device: string): Promise<SelfCode> {
  if (!DEVICE.test(device)) return { ok: false, code: "gone" };
  let pk = await keys.registeredPk();
  if (!pk) {
    const r = await keys.register();
    if (!r.ok) return r;
    pk = r.pk;
  }
  const r = await keys.post<{ code?: unknown; until?: unknown }>("/h/1/self", "health/self", { device, pk }, { retryOn: ["unknown"] });
  if (!r.ok) return r;
  const { code, until } = r.body;
  if (typeof code !== "string" || !/^\d{6}$/.test(code) || typeof until !== "number") return { ok: false, code: "server" };
  return { ok: true, code, until };
}
