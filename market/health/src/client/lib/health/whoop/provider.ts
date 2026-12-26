import type { Get, Provider } from "../cloud/link.ts";
import { DAY_MS } from "../time.ts";
import { decode } from "./decode.ts";

const MAX_PAGES = 40;
const SCOPE = "offline read:recovery read:sleep read:cycles read:workout read:body_measurement read:profile";

async function all(get: Get, path: string, start: number, end: number): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let next: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const q = new URLSearchParams({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), limit: "25" });
    if (next) q.set("nextToken", next);
    const j = await get(path, q);
    if (Array.isArray(j.records)) out.push(...j.records);
    next = typeof j.next_token === "string" && j.next_token ? j.next_token : undefined;
    if (!next) break;
  }
  return out;
}

export const WHOOP: Provider = {
  key: "whoop",
  authUrl: "https://api.prod.whoop.com/oauth/oauth2/auth",
  scope: SCOPE,
  firstDays: 30,
  againDays: 7,
  gapDays: 90,
  token: (base, form) => ({
    url: `${base}/h/1/whoop/token`,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form.grant_type === "refresh_token" ? { ...form, scope: SCOPE } : form).toString(),
    },
  }),
  readToken: (j) =>
    typeof j.access_token === "string" && typeof j.refresh_token === "string"
      ? { access: j.access_token, refresh: j.refresh_token, ttl: typeof j.expires_in === "number" ? j.expires_in * 1000 : 3_600_000 }
      : null,
  api: (base, access, path, q) => ({
    url: `${base}/h/1/whoop/${path}${q ? `?${q}` : ""}`,
    init: { headers: { authorization: `Bearer ${access}` } },
  }),
  async user(get) {
    const id = (await get("v2/user/profile/basic")).user_id;
    return typeof id === "number" || typeof id === "string" ? String(id) : null;
  },
  async pull(get, { from, now, tz }) {
    return decode(
      {
        cycles: await all(get, "v2/cycle", from, now),
        sleeps: await all(get, "v2/activity/sleep", from - DAY_MS, now),
        recoveries: await all(get, "v2/recovery", from, now),
        workouts: await all(get, "v2/activity/workout", from, now),
        body: await get("v2/user/measurement/body"),
        tz,
      },
      now,
    );
  },
};
