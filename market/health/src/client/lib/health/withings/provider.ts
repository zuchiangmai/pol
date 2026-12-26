import type { Get, Provider } from "../cloud/link.ts";
import { localDay } from "../score/sleep/clock.ts";
import { DAY_MS } from "../time.ts";
import { decode, MEAS_TYPES } from "./decode.ts";

const MAX_PAGES = 40;
const SLEEP_FIELDS =
  "total_sleep_time,lightsleepduration,remsleepduration,deepsleepduration,sleep_efficiency,sleep_latency,wakeupduration,wakeupcount,hr_average,hr_min,rr_average,apnea_hypopnea_index,sleep_score";
const ACTIVITY_FIELDS = "steps,distance,elevation,calories,totalcalories";

async function pages(
  get: Get,
  path: string,
  q: Record<string, string>,
  key: string,
): Promise<{ rows: Record<string, unknown>[]; zone: unknown }> {
  const rows: Record<string, unknown>[] = [];
  let zone: unknown = null;
  let offset: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const p = new URLSearchParams(q);
    if (offset) p.set("offset", offset);
    const j = await get(path, p);
    zone ??= j.timezone;
    const list = j[key];
    if (Array.isArray(list)) for (const r of list) if (r && typeof r === "object") rows.push(r as Record<string, unknown>);
    offset = j.more === 1 || j.more === true ? String(j.offset ?? "") : undefined;
    if (!offset) break;
  }
  return { rows, zone };
}

export const WITHINGS: Provider = {
  key: "withings",
  authUrl: "https://account.withings.com/oauth2_user/authorize2",
  scope: "user.info,user.metrics,user.activity",
  firstDays: 30,
  againDays: 7,
  gapDays: 90,
  token: (base, form) => ({
    url: `${base}/h/1/withings/token`,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ action: "requesttoken", ...form }).toString(),
    },
  }),
  readToken: (j) => {
    const b = j.status === 0 && j.body && typeof j.body === "object" ? (j.body as Record<string, unknown>) : null;
    if (!b || typeof b.access_token !== "string" || typeof b.refresh_token !== "string") return null;
    return {
      access: b.access_token,
      refresh: b.refresh_token,
      ttl: typeof b.expires_in === "number" ? b.expires_in * 1000 : 3 * 3_600_000,
      ...(typeof b.userid === "string" || typeof b.userid === "number" ? { user: String(b.userid) } : {}),
    };
  },
  api: (base, access, path, q) => ({
    url: `${base}/h/1/withings/${path}`,
    init: {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/x-www-form-urlencoded" },
      body: q ? q.toString() : "",
    },
  }),
  tokenFail: (j) => {
    if (j.status === 0) return null;
    if (j.status === 601) return "slow";
    const why = typeof j.error === "string" ? j.error : "";
    if (/client[ _]?(id|secret)/i.test(why)) return "client";
    return /invalid[ _](refresh[ _]?token|code|grant)\b/i.test(why) ? "reauth" : "server";
  },
  unwrap: (j) => {
    if (j.status === 0) return j.body && typeof j.body === "object" ? (j.body as Record<string, unknown>) : {};
    if (j.status === 401 || j.status === 100 || j.status === 101 || j.status === 102 || j.status === 200) return "auth";
    if (j.status === 601) return "slow";
    return "server";
  },
  async pull(get, { from, now, tz }) {
    const meas = await pages(
      get,
      "measure",
      {
        action: "getmeas",
        meastypes: MEAS_TYPES,
        category: "1",
        startdate: String(Math.floor(from / 1000)),
        enddate: String(Math.ceil(now / 1000)),
      },
      "measuregrps",
    );
    const sleeps: Record<string, unknown>[] = [];
    for (let at = from; localDay(at, tz) <= localDay(now, tz); at += 7 * DAY_MS) {
      const to = Math.min(at + 6 * DAY_MS, now);
      const p = await pages(
        get,
        "v2/sleep",
        { action: "getsummary", startdateymd: localDay(at, tz), enddateymd: localDay(to, tz), data_fields: SLEEP_FIELDS },
        "series",
      );
      sleeps.push(...p.rows);
    }
    const acts = await pages(
      get,
      "v2/measure",
      { action: "getactivity", startdateymd: localDay(from, tz), enddateymd: localDay(now, tz), data_fields: ACTIVITY_FIELDS },
      "activities",
    );
    return decode(
      { groups: meas.rows, groupsZone: typeof meas.zone === "string" ? meas.zone : null, sleeps, activities: acts.rows, tz },
      now,
    );
  },
};
