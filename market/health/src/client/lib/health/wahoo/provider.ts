import type { Provider } from "../cloud/link.ts";
import { decode } from "./decode.ts";

const API = "https://api.wahooligan.com";
const PER_PAGE = 50;
const MAX_PAGES = 40;

export const WAHOO: Provider = {
  key: "wahoo",
  authUrl: `${API}/oauth/authorize`,
  scope: "user_read workouts_read offline_data",
  pkce: true,
  open: true,
  revoke: "v1/permissions",
  firstDays: 90,
  againDays: 7,
  gapDays: 365,
  token: (_base, form) => ({
    url: `${API}/oauth/token`,
    init: {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form).toString(),
    },
  }),
  readToken: (j) =>
    typeof j.access_token === "string" && typeof j.refresh_token === "string"
      ? { access: j.access_token, refresh: j.refresh_token, ttl: (typeof j.expires_in === "number" ? j.expires_in : 7200) * 1000 }
      : null,
  api: (_base, access, path, q) => ({
    url: `${API}/${path}${q ? `?${q}` : ""}`,
    init: { headers: { authorization: `Bearer ${access}`, accept: "application/json" } },
  }),
  async user(get) {
    const id = (await get("v1/user")).id;
    return typeof id === "number" || typeof id === "string" ? String(id) : null;
  },
  async pull(get, { from, tz }) {
    const rows: Record<string, unknown>[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await get("v1/workouts", new URLSearchParams({ page: String(page), per_page: String(PER_PAGE) }));
      const list = Array.isArray(j.workouts) ? j.workouts.filter((w): w is Record<string, unknown> => !!w && typeof w === "object") : [];
      rows.push(...list);
      const oldest = list.at(-1)?.starts;
      const total = typeof j.total === "number" ? j.total : null;
      if (!list.length || (total !== null && rows.length >= total) || (typeof oldest === "string" && Date.parse(oldest) < from)) break;
    }
    return decode(
      rows.filter((w) => typeof w.starts === "string" && Date.parse(w.starts) >= from),
      tz,
    );
  },
};
