import type { Get, Maybe, Provider } from "../cloud/link.ts";
import { decode } from "./decode.ts";

const DAY = 86_400_000;
const MAX_PAGES = 40;

const dateOf = (t: number, tz: number): string => new Date(t + tz * 60_000).toISOString().slice(0, 10);

async function all(get: Get | Maybe, path: string, start: string, end: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let next: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const q = new URLSearchParams({ start_date: start, end_date: end });
    if (next) q.set("next_token", next);
    const j = await get(path, q);
    if (!j) break;
    if (Array.isArray(j.data)) for (const r of j.data) if (r && typeof r === "object") out.push(r as Record<string, unknown>);
    next = typeof j.next_token === "string" && j.next_token ? j.next_token : undefined;
    if (!next) break;
  }
  return out;
}

export const OURA: Provider = {
  key: "oura",
  authUrl: "https://cloud.ouraring.com/oauth/authorize",
  scope: "personal daily workout spo2",
  pkce: true,
  firstDays: 30,
  againDays: 7,
  gapDays: 90,
  token: (base, form) => ({
    url: `${base}/h/1/oura/token`,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    },
  }),
  readToken: (j) =>
    typeof j.access_token === "string" && typeof j.refresh_token === "string"
      ? { access: j.access_token, refresh: j.refresh_token, ttl: typeof j.expires_in === "number" ? j.expires_in * 1000 : DAY }
      : null,
  api: (base, access, path, q) => ({
    url: `${base}/h/1/oura/${path}${q ? `?${q}` : ""}`,
    init: { headers: { authorization: `Bearer ${access}` } },
  }),
  async user(get) {
    const id = (await get("v2/usercollection/personal_info")).id;
    return typeof id === "string" && /^[0-9A-Za-z-]{1,64}$/.test(id) ? id : null;
  },
  async pull(get, { from, now, tz }, maybe) {
    const start = dateOf(from, tz);
    const end = dateOf(now + DAY, tz);
    const sleeps = await all(get, "v2/usercollection/sleep", dateOf(from - DAY, tz), end);
    return decode(
      {
        sleeps,
        dailySleeps: await all(get, "v2/usercollection/daily_sleep", start, end),
        spo2: await all(maybe, "v2/usercollection/daily_spo2", start, end),
        activities: await all(get, "v2/usercollection/daily_activity", start, end),
        workouts: await all(maybe, "v2/usercollection/workout", start, end),
        personal: await maybe("v2/usercollection/personal_info"),
        tz,
      },
      now,
    );
  },
};
