import type { Provider } from "../cloud/link.ts";
import { type Decoded, decodeOrders } from "./decode.ts";

interface CanteenSite {
  base: string;
  client: string;
}

const LOG = "api/v1/me/health/log";
const DAY_MS = 86_400_000;
const MAX_DAYS = 365;
const MAX_PAGES = 50;

export function canteenSite(env: Record<string, string | undefined>): CanteenSite | null {
  const client = env.VITE_CANTEEN_CLIENT?.trim();
  const raw = env.VITE_CANTEEN_URL?.trim();
  if (!client || !raw) return null;
  try {
    const u = new URL(raw);
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
    return { base: u.origin + u.pathname.replace(/\/+$/, ""), client };
  } catch {
    return null;
  }
}

const form = (url: string, fields: Record<string, string>) => ({
  url,
  init: {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
  },
});

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export const canteenProvider = ({ base }: CanteenSite): Provider<Decoded> => ({
  key: "healthyliving",
  authUrl: `${base}/oauth/authorize`,
  issuer: base,
  scope: "nutrition:read",
  pkce: true,
  open: true,
  keepsOld: true,
  everyMs: 14 * 60_000,
  firstDays: MAX_DAYS,
  againDays: 31,
  gapDays: MAX_DAYS,
  token: (_base, fields) => form(`${base}/oauth/token`, fields),
  readToken(j) {
    const access = text(j.access_token);
    const refresh = text(j.refresh_token);
    const user = text(j.member_id);
    const name = text(j.member_name)?.slice(0, 80);
    if (!access || !refresh) return null;
    const ttl = (typeof j.expires_in === "number" ? j.expires_in : 3600) * 1000;
    return { access, refresh, ttl, ...(user ? { user } : {}), ...(name ? { name } : {}) };
  },
  revokeWith: (token, client, all) => form(`${base}/oauth/revoke`, { token, client_id: client, ...(all ? { all_devices: "true" } : {}) }),
  api: (_base, access, path, q) => ({
    url: `${base}/${path}${q ? `?${q}` : ""}`,
    init: { headers: { authorization: `Bearer ${access}`, accept: "application/json" } },
  }),
  async pull(get, { from, now }) {
    const days = String(Math.min(MAX_DAYS, Math.max(1, Math.ceil((now - from) / DAY_MS))));
    const pages: unknown[] = [];
    let page: string | null = null;
    do {
      const j: Record<string, unknown> = await get(LOG, new URLSearchParams({ days, ...(page ? { page } : {}) }));
      pages.push(j);
      page = typeof j.next === "string" || typeof j.next === "number" ? String(j.next) || null : null;
    } while (page && pages.length < MAX_PAGES);
    return decodeOrders(pages);
  },
});
