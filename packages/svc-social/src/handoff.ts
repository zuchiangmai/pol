import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import type { PendingAuthTable } from "./store.ts";

/** Safe internal callback destination used by one-time organization Connect Links. */
export const SOCIAL_HANDOFF_RETURN = "/.well-known/pol-social/handoff";

const MAX_FORM_BYTES = 8 * 1024;

const PLATFORM_TITLE: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

function isSocialPlatform(raw: string): raw is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(raw);
}

function escapeHtml(raw: string): string {
  return raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function htmlPage(title: string, bodyHtml: string, status = 200, allowSelfForm = false): Response {
  const csp = allowSelfForm
    ? "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
    : "default-src 'none'; style-src 'unsafe-inline'";
  const doc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f6f4;
    --card: #ffffff;
    --ink: #161615;
    --muted: #62615d;
    --line: #e4e3de;
    --accent: #181817;
    --accent-ink: #ffffff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #121211;
      --card: #1c1c1a;
      --ink: #f2f1ed;
      --muted: #a1a09a;
      --line: #2e2e2b;
      --accent: #f2f1ed;
      --accent-ink: #121211;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: var(--bg);
    color: var(--ink);
    font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  main {
    width: 100%;
    max-width: 440px;
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 24px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  h1 { margin: 0 0 10px; font-size: 20px; line-height: 1.3; }
  p { margin: 0 0 16px; color: var(--muted); }
  .note {
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px solid var(--line);
    font-size: 13.5px;
    margin-bottom: 18px;
  }
  label { display: block; font-size: 13px; font-weight: 600; margin: 12px 0 6px; }
  input {
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--ink);
    font-size: 15px;
  }
  .btn {
    display: inline-flex;
    width: 100%;
    min-height: 44px;
    margin-top: 16px;
    align-items: center;
    justify-content: center;
    padding: 10px 16px;
    border-radius: 10px;
    border: 0;
    background: var(--accent);
    color: var(--accent-ink);
    font-size: 15px;
    font-weight: 600;
    text-decoration: none;
    cursor: pointer;
  }
</style>
</head>
<body>
<main>${bodyHtml}</main>
</body>
</html>`;
  return new Response(doc, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
    },
  });
}

/** Builds the relative URL path for a one-time city account Connect Link. */
export function socialConnectPath(platform: SocialPlatform, state: string): string {
  return `/.well-known/pol-social/connect/${platform}/${encodeURIComponent(state)}`;
}

/** Form payload submitted on a Bluesky or Farcaster one-time Connect Link page. */
export interface SocialHandoffFormInput {
  readonly state: string;
  readonly handle: string;
  readonly secret: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

/** Dependencies required to serve one-time Connect Link and handoff completion endpoints. */
export interface SocialHandoffDeps {
  readonly city: string;
  readonly pending: PendingAuthTable;
  readonly origin?: string;
  completeForm(platform: SocialPlatform, by: string, input: SocialHandoffFormInput): Promise<void>;
  log(platform: SocialPlatform, reason: string, detail: string): void;
}

async function readFormParams(req: Request): Promise<URLSearchParams | undefined> {
  const reader = req.body?.getReader();
  if (!reader) return new URLSearchParams();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    total += step.value.byteLength;
    if (total > MAX_FORM_BYTES) return undefined;
    chunks.push(step.value);
  }
  const merged = Buffer.concat(chunks).toString("utf8");
  return new URLSearchParams(merged);
}

/** Handles `/.well-known/pol-social/connect/...` and `/.well-known/pol-social/handoff` requests. */
export async function handleSocialHandoff(req: Request, rest: string, deps: SocialHandoffDeps): Promise<Response | undefined> {
  const reqUrl = new URL(req.url);
  const origin = (deps.origin ?? reqUrl.origin).replace(/\/+$/, "");

  if (rest === "handoff" && (req.method === "GET" || req.method === "HEAD")) {
    const connected = reqUrl.searchParams.get("connected") ?? "";
    if (isSocialPlatform(connected)) {
      const label = PLATFORM_TITLE[connected];
      const res = htmlPage(
        `已完成 ${label} 绑定`,
        `<h1>已完成 ${escapeHtml(label)} 账号绑定</h1><p>该账号已归入本城邦主机统一管理。协调者现在可以在「大使馆」中查看该账号并分配成员发布权限，你可以安全关闭此页面。</p>`,
      );
      return req.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
    }
    const err = reqUrl.searchParams.get("social_err") ?? "failed";
    const plRaw = reqUrl.searchParams.get("platform") ?? "";
    const label = isSocialPlatform(plRaw) ? PLATFORM_TITLE[plRaw] : "社交平台";
    const body =
      err === "denied"
        ? `<h1>授权已取消</h1><p>你在 ${escapeHtml(label)} 页面取消了授权，账号未绑定。</p>`
        : err === "expired"
          ? `<h1>绑定链接已失效</h1><p>此一次性绑定链接已过期或已使用，请联系城邦协调者重新生成。</p>`
          : `<h1>绑定未完成</h1><p>${escapeHtml(label)} 未能完成本次授权，请联系城邦协调者重新生成绑定链接再试。</p>`;
    const res = htmlPage("绑定未完成", body);
    return req.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
  }

  if (!rest.startsWith("connect/")) return undefined;

  const segments = rest.slice("connect/".length).split("/").filter(Boolean);
  const [platformRaw = "", rawState = "", extra] = segments;
  if (extra !== undefined || !isSocialPlatform(platformRaw) || !rawState) {
    return htmlPage("链接无效", "<h1>绑定链接无效</h1><p>请确认链接完整无误，或联系城邦协调者重新生成。</p>", 404);
  }
  let state: string;
  try {
    state = decodeURIComponent(rawState);
  } catch {
    return htmlPage("链接无效", "<h1>绑定链接无效</h1><p>请确认链接完整无误。</p>", 400);
  }

  const label = PLATFORM_TITLE[platformRaw];

  if (req.method === "GET" || req.method === "HEAD") {
    const entry = deps.pending.peek(state, platformRaw);
    if (!entry || entry.by !== deps.city || entry.returnTo !== SOCIAL_HANDOFF_RETURN) {
      const expired = htmlPage(
        "绑定链接已失效",
        "<h1>绑定链接已失效</h1><p>此一次性绑定链接已过期或已使用，请联系城邦协调者重新生成。</p>",
        410,
      );
      return req.method === "HEAD" ? new Response(null, { status: 410, headers: expired.headers }) : expired;
    }

    if (entry.authUrl) {
      const page = htmlPage(
        `绑定城邦 ${label} 账号`,
        `<h1>绑定城邦 ${escapeHtml(label)} 账号</h1>
<p>你正在受邀将 ${escapeHtml(label)} 账号绑定到本城邦统一管理。</p>
<div class="note">请先确认当前浏览器已登录要绑定的目标主号（或使用无痕窗口打开本链接），再点击下方按钮完成授权。此链接仅限使用一次。</div>
<a class="btn" href="${escapeHtml(entry.authUrl)}">前往 ${escapeHtml(label)} 官方页面授权 ↗</a>`,
      );
      return req.method === "HEAD" ? new Response(null, { status: 200, headers: page.headers }) : page;
    }

    const action = socialConnectPath(platformRaw, state);
    const extraFields =
      platformRaw === "bsky"
        ? `<label for="f-pds">PDS 地址（可选）</label><input id="f-pds" name="pds" placeholder="https://bsky.social" autocomplete="off" />`
        : `<label for="f-fid">FID（可选）</label><input id="f-fid" name="fid" placeholder="12345" autocomplete="off" /><label for="f-api">Neynar API 密钥（可选）</label><input id="f-api" name="apiKey" type="password" placeholder="NEYNAR_..." autocomplete="off" />`;
    const secretLabel = platformRaw === "bsky" ? "应用专用密码" : "已授权的 Signer UUID 或密钥";
    const handlePlaceholder = platformRaw === "bsky" ? "alice.bsky.social" : "alice";
    const page = htmlPage(
      `绑定城邦 ${label} 账号`,
      `<h1>绑定城邦 ${escapeHtml(label)} 账号</h1>
<p>凭据仅加密保存在城邦主机，不写入公开记录；此链接仅限使用一次。</p>
<form method="post" action="${escapeHtml(action)}">
  <label for="f-handle">${escapeHtml(label)} 用户名</label>
  <input id="f-handle" name="handle" required placeholder="${escapeHtml(handlePlaceholder)}" autocomplete="off" />
  <label for="f-secret">${escapeHtml(secretLabel)}</label>
  <input id="f-secret" name="secret" type="password" required autocomplete="off" />
  ${extraFields}
  <button class="btn" type="submit">确认绑定到本城邦</button>
</form>`,
      200,
      true,
    );
    return req.method === "HEAD" ? new Response(null, { status: 200, headers: page.headers }) : page;
  }

  if (req.method === "POST") {
    if (platformRaw !== "bsky" && platformRaw !== "farcaster") {
      return Response.redirect(`${origin}${SOCIAL_HANDOFF_RETURN}?social_err=failed&platform=${platformRaw}`, 303);
    }
    const form = await readFormParams(req);
    const handle = form?.get("handle")?.trim().replace(/^@/, "") ?? "";
    const secret = form?.get("secret")?.trim() ?? "";
    if (!form || !handle || !secret) {
      return htmlPage("请填写完整信息", "<h1>请填写用户名与密钥</h1><p>请返回上一页填写完整的账号与专用密钥后再提交。</p>", 400);
    }
    const peeked = deps.pending.peek(state, platformRaw);
    if (!peeked || peeked.by !== deps.city || peeked.returnTo !== SOCIAL_HANDOFF_RETURN) {
      return Response.redirect(`${origin}${SOCIAL_HANDOFF_RETURN}?social_err=expired&platform=${platformRaw}`, 303);
    }
    if (platformRaw === "bsky") {
      const taken = deps.pending.take(state, "bsky", deps.city);
      if (!taken) {
        return Response.redirect(`${origin}${SOCIAL_HANDOFF_RETURN}?social_err=expired&platform=bsky`, 303);
      }
    }
    const pds = form.get("pds")?.trim() || undefined;
    const fid = form.get("fid")?.trim() || undefined;
    const apiKey = form.get("apiKey")?.trim() || undefined;
    try {
      await deps.completeForm(platformRaw, deps.city, {
        state,
        handle,
        secret,
        ...(pds ? { pds } : {}),
        ...(fid ? { fid } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
      deps.pending.take(state, platformRaw, deps.city);
      return Response.redirect(`${origin}${SOCIAL_HANDOFF_RETURN}?connected=${platformRaw}`, 303);
    } catch (err) {
      deps.pending.take(state, platformRaw, deps.city);
      deps.log(platformRaw, "failed", err instanceof Error ? err.message : String(err));
      return Response.redirect(`${origin}${SOCIAL_HANDOFF_RETURN}?social_err=failed&platform=${platformRaw}`, 303);
    }
  }

  return undefined;
}
