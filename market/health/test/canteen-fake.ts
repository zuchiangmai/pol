import { createHash, randomBytes } from "node:crypto";
import { pages } from "./meals-sample.ts";

export const CLIENT = "simulated-client";

const MEMBERS = {
  "member-a": { name: "A***a", meals: "meals" },
  "member-b": { name: "B***b", meals: "meals-n-3" },
  "member-new": { name: "N***w", meals: "meals-n-0" },
} as const;
type Member = keyof typeof MEMBERS;

interface Grant {
  member: Member;
  access: string;
  refresh: string;
  live: boolean;
}

export interface FakeCanteen {
  handle(req: Request): Promise<Response>;
  approve(url: string, member: Member | null): string;
  expireAll(): void;
  down: boolean;
  live(): number;
  asked: string[];
}

const token = (kind: string) => `${kind}_${randomBytes(18).toString("base64url")}`;
const escaped = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const isMember = (v: string | null): v is Member => v !== null && Object.hasOwn(MEMBERS, v);

export function fakeCanteen(base: string, today?: () => string): FakeCanteen {
  const prefix = new URL(base).pathname.replace(/\/$/, "");
  const codes = new Map<string, { member: Member; challenge: string; redirect: string; until: number }>();
  const grants: Grant[] = [];
  const day = today ?? (() => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10));

  const json = (v: unknown, status = 200) => Response.json(v, { status, headers: { "cache-control": "no-store" } });
  const page = (body: string) =>
    new Response(
      `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Simulated canteen</title><style>
body{font:17px/1.5 system-ui;max-width:420px;margin:0 auto;padding:24px;color:#17332b;background:#f7f8f5}a{display:block;margin:12px 0;padding:14px 18px;border-radius:12px;background:#1f5e4b;color:#fff;text-decoration:none}a.no{background:#e3e7e1;color:#17332b}small{color:#5a6b64}</style>${body}`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );

  const pair = (g: Grant) =>
    json({
      access_token: g.access,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: g.refresh,
      scope: "nutrition:read",
      member_id: g.member,
      member_name: MEMBERS[g.member].name,
    });

  const exchange = (f: URLSearchParams): Response => {
    if (f.get("client_id") !== CLIENT) return json({ error: "invalid_client" }, 401);
    if (f.get("grant_type") === "refresh_token") {
      const g = grants.find((x) => x.live && x.refresh === f.get("refresh_token"));
      if (!g) return json({ error: "invalid_grant" }, 400);
      Object.assign(g, { access: token("hlat"), refresh: token("hlrt") });
      return pair(g);
    }
    if (f.get("grant_type") !== "authorization_code") return json({ error: "unsupported_grant_type" }, 400);
    const c = codes.get(f.get("code") ?? "");
    codes.delete(f.get("code") ?? "");
    const proof = createHash("sha256")
      .update(f.get("code_verifier") ?? "")
      .digest("base64url");
    if (!c || c.until < Date.now() || c.redirect !== f.get("redirect_uri") || proof !== c.challenge)
      return json({ error: "invalid_grant" }, 400);
    const g: Grant = { member: c.member, access: token("hlat"), refresh: token("hlrt"), live: true };
    grants.push(g);
    return pair(g);
  };

  const revoke = (f: URLSearchParams): Response => {
    const g = grants.find((x) => x.live && [x.access, x.refresh].includes(f.get("token") ?? ""));
    for (const x of grants) if (g && (x === g || (f.get("all_devices") === "true" && x.member === g.member))) x.live = false;
    return new Response(null, { status: 200 });
  };

  const log = (req: Request, q: URLSearchParams): Response => {
    const g = grants.find((x) => x.live && `Bearer ${x.access}` === req.headers.get("authorization"));
    if (!g) return json({ error: "invalid_token" }, 401);
    const [all] = pages(MEMBERS[g.member].meals, day()) as [{ orders: { day: string; id: string }[] }];
    const from = new Date(Date.parse(day()) - Number(q.get("days") ?? 30) * 86_400_000).toISOString().slice(0, 10);
    const orders = all.orders.filter((o) => o.day >= from).map((o) => ({ ...o, id: `${g.member}-${o.id}` }));
    const at = Number(q.get("page") ?? 0);
    const next = at + 200 < orders.length ? String(at + 200) : null;
    return json({ member_id: g.member, cursor: Date.now() - 60_000, next, orders: orders.slice(at, at + 200), tombstones: [] });
  };

  const api: FakeCanteen = {
    down: false,
    asked: [],
    live: () => grants.filter((g) => g.live).length,
    expireAll() {
      for (const g of grants) g.live = false;
    },
    approve(url, member) {
      const q = new URL(url).searchParams;
      const back = new URL(q.get("redirect_uri") ?? "");
      back.searchParams.set("state", q.get("state") ?? "");
      back.searchParams.set("iss", base);
      if (member) {
        const code = token("code");
        codes.set(code, {
          member,
          challenge: q.get("code_challenge") ?? "",
          redirect: q.get("redirect_uri") ?? "",
          until: Date.now() + 60_000,
        });
        back.searchParams.set("code", code);
      } else back.searchParams.set("error", "access_denied");
      return back.href;
    },
    async handle(req) {
      const url = new URL(req.url);
      const path = url.pathname.slice(prefix.length);
      const q = url.searchParams;
      api.asked.push(`${req.method} ${path}${url.search}`);
      if (path === "/oauth/authorize") {
        if (q.get("client_id") !== CLIENT || !q.get("redirect_uri") || q.get("code_challenge_method") !== "S256")
          return new Response("Bad request", { status: 400 });
        const choice = q.get("choose");
        if (choice) return Response.redirect(api.approve(url.href, isMember(choice) ? choice : null), 302);
        const link = (who: string, label: string, no = false) =>
          `<a${no ? ' class="no"' : ""} href="${escaped(`${prefix}${path}?${q}&choose=${who}`)}">${label}</a>`;
        return page(
          `<p><small>Simulated canteen, for development only</small></p><h1>Allow PhysiMind Health to read your meals?</h1>${link("member-a", "Allow as A***a (a year of meals)")}${link("member-b", "Allow as B***b (another member)")}${link("member-new", "Allow as N***w (no meals yet)")}${link("no", "Don’t allow", true)}`,
        );
      }
      if (path === "/control") {
        if (q.get("do") === "expire") api.expireAll();
        if (q.get("do") === "down") api.down = true;
        if (q.get("do") === "up") api.down = false;
        return page(
          `<h1>Simulated canteen</h1><p>${api.down ? "Down" : "Running"}. ${api.live()} connected.</p><a href="${prefix}/control?do=expire">Expire every connection</a><a href="${prefix}/control?do=${api.down ? "up" : "down"}">${api.down ? "Bring the service back" : "Take the service down"}</a>`,
        );
      }
      const cors = (res: Response): Response => {
        res.headers.set("access-control-allow-origin", req.headers.get("origin") ?? "null");
        res.headers.set("access-control-allow-headers", "Authorization, Content-Type");
        res.headers.set("vary", "Origin");
        return res;
      };
      if (req.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
      if (api.down) return cors(json({ error: "server_error" }, 500));
      if (path === "/oauth/token") return cors(exchange(new URLSearchParams(await req.text())));
      if (path === "/oauth/revoke") return cors(revoke(new URLSearchParams(await req.text())));
      if (path === "/api/v1/me/health/log") return cors(log(req, q));
      return cors(json({ error: "not_found" }, 404));
    },
  };
  return api;
}
