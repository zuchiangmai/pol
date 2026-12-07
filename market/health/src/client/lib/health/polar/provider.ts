import type { Provider } from "../cloud/link.ts";
import { decode } from "./decode.ts";

const DAY = 86_400_000;
const WINDOW_DAYS = 27;

const dateOf = (t: number, tz: number): string => new Date(t + tz * 60_000).toISOString().slice(0, 10);
const listOf = (j: Record<string, unknown> | null, key: string): Record<string, unknown>[] => {
  const v = Array.isArray(j) ? j : j?.[key];
  return Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : [];
};
const memberId = (): string => {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => abc[b % abc.length]).join("");
};

export const POLAR: Provider = {
  key: "polar",
  authUrl: "https://flow.polar.com/oauth2/authorization",
  scope: "accesslink.read_all",
  firstDays: WINDOW_DAYS,
  againDays: 7,
  gapDays: WINDOW_DAYS,
  token: (base, form) => {
    const { client_id = "", client_secret = "", ...rest } = form;
    return {
      url: `${base}/h/1/polar/token`,
      init: {
        method: "POST",
        headers: {
          authorization: `Basic ${btoa(`${client_id}:${client_secret}`)}`,
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams(rest).toString(),
      },
    };
  },
  readToken: (j) => {
    if (typeof j.access_token !== "string" || !j.access_token) return null;
    const user = j.x_user_id;
    return {
      access: j.access_token,
      ...(typeof j.expires_in === "number" ? { ttl: j.expires_in * 1000 } : {}),
      ...(typeof user === "number" || typeof user === "string" ? { user: String(user) } : {}),
    };
  },
  api: (base, access, path, q, body) => ({
    url: `${base}/h/1/polar/${path}${q ? `?${q}` : ""}`,
    init:
      body === undefined
        ? { headers: { authorization: `Bearer ${access}`, accept: "application/json" } }
        : {
            method: "POST",
            headers: { authorization: `Bearer ${access}`, accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify(body),
          },
  }),
  async enroll(post) {
    const status = await post("v3/users", { "member-id": memberId() });
    if (status === 200 || status === 409) return null;
    if (status === 403) return "forbidden";
    if (status === 401) return "state";
    return status === 429 ? "slow" : "server";
  },
  async pull(get, { from, now, tz }, maybe) {
    const start = Math.max(from, now - WINDOW_DAYS * DAY);
    const q = new URLSearchParams();
    q.set("from", dateOf(start, tz));
    q.set("to", dateOf(now, tz));
    return decode(
      {
        sleeps: listOf(await maybe("v3/users/sleep"), "nights"),
        recharges: listOf(await maybe("v3/users/nightly-recharge"), "recharges"),
        activities: listOf(await get("v3/users/activities", q), "activities"),
        exercises: listOf(await maybe("v3/exercises"), "exercises"),
        tz,
      },
      now,
    );
  },
};
