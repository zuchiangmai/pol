export type EchoAccountMode = "auto" | "link_only";
export type EchoIdentityTrust = "self" | "steward" | "observed";

interface EchoStandardAccount {
  readonly pf: string;
  readonly handle: string;
  readonly acct: string;
  readonly id?: string;
  readonly url?: string;
  readonly mode?: EchoAccountMode;
  readonly trust?: EchoIdentityTrust;
}

const PUBLIC_PLATFORM_HOSTS: ReadonlySet<string> = new Set([
  "x.com",
  "twitter.com",
  "mobile.twitter.com",
  "fxtwitter.com",
  "vxtwitter.com",
  "instagram.com",
  "threads.net",
  "facebook.com",
  "github.com",
  "bsky.app",
  "bsky.social",
  "mp.weixin.qq.com",
  "weixin.qq.com",
  "xiaohongshu.com",
  "xhslink.com",
  "bilibili.com",
  "m.bilibili.com",
  "space.bilibili.com",
  "b23.tv",
  "douyin.com",
  "v.douyin.com",
  "zhihu.com",
  "zhuanlan.zhihu.com",
  "weibo.com",
  "m.weibo.cn",
  "youtube.com",
  "m.youtube.com",
  "youtu.be",
  "reddit.com",
  "old.reddit.com",
  "news.ycombinator.com",
  "warpcast.com",
  "farcaster.xyz",
  "t.me",
  "telegram.me",
  "linkedin.com",
  "medium.com",
  "substack.com",
  "xiaoyuzhoufm.com",
  "lu.ma",
  "luma.com",
]);

const AUTO_FEED_PLATFORMS: ReadonlySet<string> = new Set([
  "x",
  "ins",
  "wx",
  "github",
  "bsky",
  "mastodon",
  "hn",
  "reddit",
  "farcaster",
  "youtube",
]);

const B64_ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Ascii(input: string): string | undefined {
  const clean = input.replace(/\s+/g, "");
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return undefined;
  let out = "";
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_ABC.indexOf(clean[i] ?? "");
    const c1 = B64_ABC.indexOf(clean[i + 1] ?? "");
    const c2 = clean[i + 2] === "=" ? -1 : B64_ABC.indexOf(clean[i + 2] ?? "");
    const c3 = clean[i + 3] === "=" ? -1 : B64_ABC.indexOf(clean[i + 3] ?? "");
    if (c0 < 0 || c1 < 0 || (clean[i + 2] !== "=" && c2 < 0) || (clean[i + 3] !== "=" && c3 < 0)) return undefined;
    const b0 = (c0 << 2) | (c1 >> 4);
    out += String.fromCharCode(b0);
    if (c2 >= 0) {
      const b1 = ((c1 & 15) << 4) | (c2 >> 2);
      out += String.fromCharCode(b1);
      if (c3 >= 0) {
        const b2 = ((c2 & 3) << 6) | c3;
        out += String.fromCharCode(b2);
      }
    }
  }
  return out;
}

function encodeBase64Ascii(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 3) {
    const b0 = input.charCodeAt(i);
    const has1 = i + 1 < input.length;
    const has2 = i + 2 < input.length;
    const b1 = has1 ? input.charCodeAt(i + 1) : 0;
    const b2 = has2 ? input.charCodeAt(i + 2) : 0;
    out += B64_ABC[b0 >> 2] ?? "";
    out += B64_ABC[((b0 & 3) << 4) | (b1 >> 4)] ?? "";
    out += has1 ? (B64_ABC[((b1 & 15) << 2) | (b2 >> 6)] ?? "") : "=";
    out += has2 ? (B64_ABC[b2 & 63] ?? "") : "=";
  }
  return out;
}

function decodeWechatBiz(rawBiz: string): { readonly biz: string; readonly uin: string } | undefined {
  let decodedParam = rawBiz.trim();
  try {
    decodedParam = decodeURIComponent(decodedParam);
  } catch {}
  const uin = decodeBase64Ascii(decodedParam);
  if (!uin || !/^\d{5,20}$/.test(uin)) return undefined;
  return { biz: encodeBase64Ascii(uin), uin };
}

function encodeWechatUinToBiz(uin: string): string | undefined {
  const clean = uin.trim();
  if (!/^\d{5,20}$/.test(clean)) return undefined;
  return encodeBase64Ascii(clean);
}

export function normalizePlatformId(raw: string): string {
  const k = raw.trim().toLowerCase();
  if (k === "twitter" || k === "x-article") return "x";
  if (k === "wechat" || k === "weixin") return "wx";
  if (k === "instagram") return "ins";
  if (k === "bluesky") return "bsky";
  if (k === "substack-note") return "substack";
  if (k === "bilibili") return "bili";
  if (k === "xiaohongshu") return "xhs";
  if (k === "website") return "web";
  return k || "web";
}

export function isPublicPlatformHost(hostRaw: string): boolean {
  const host = hostRaw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
  if (!host) return false;
  if (PUBLIC_PLATFORM_HOSTS.has(host)) return true;
  for (const known of PUBLIC_PLATFORM_HOSTS) {
    if (host.endsWith(`.${known}`) && known !== "substack.com" && known !== "bsky.social") return true;
  }
  return false;
}

export function isPlatformQuery(term: string): boolean {
  const domain = term
    .trim()
    .replace(/^web:/i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  return !domain.includes("/") && isPublicPlatformHost(domain);
}

function defaultModeForPlatform(pf: string): EchoAccountMode {
  return AUTO_FEED_PLATFORMS.has(normalizePlatformId(pf)) ? "auto" : "link_only";
}

function toAcctUri(pfRaw: string, handleRaw: string): string {
  const pf = normalizePlatformId(pfRaw);
  const clean = handleRaw.trim().replace(/^@+/, "");
  const lower = clean.toLowerCase();
  if (!lower) return `acct:unknown@${pf}.invalid`;
  if (lower.startsWith("acct:")) return lower;
  if (pf === "mastodon") return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@mastodon.social`;
  if (pf === "bsky") return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@bsky.social`;
  if (pf === "x") return `acct:${lower}@x.com`;
  if (pf === "github") return `acct:${lower}@github.com`;
  if (pf === "ins") return `acct:${lower}@instagram.com`;
  if (pf === "wx") return `acct:${lower}@mp.weixin.qq.com`;
  if (pf === "xhs") return `acct:${lower}@xiaohongshu.com`;
  if (pf === "bili") return `acct:${lower}@bilibili.com`;
  if (pf === "douyin") return `acct:${lower}@douyin.com`;
  if (pf === "zhihu") return `acct:${lower}@zhihu.com`;
  if (pf === "weibo") return `acct:${lower}@weibo.com`;
  if (pf === "youtube") return `acct:${lower}@youtube.com`;
  if (pf === "farcaster") return `acct:${lower}@farcaster.xyz`;
  if (pf === "reddit") return `acct:${lower}@reddit.com`;
  if (pf === "hn") return `acct:${lower}@news.ycombinator.com`;
  if (pf === "telegram") return `acct:${lower}@t.me`;
  if (pf === "xyz") return `acct:${lower}@xiaoyuzhoufm.com`;
  if (pf === "substack") {
    return lower.endsWith(".substack.com") ? `acct:newsletter@${lower}` : `acct:${lower}@substack.com`;
  }
  if (pf === "web" || pf === "rss") {
    const dom = lower.replace(/^https?:\/\//, "").split("/")[0] ?? lower;
    return `acct:site@${dom}`;
  }
  return lower.includes("@") ? `acct:${lower}` : `acct:${lower}@${pf}`;
}

function canonicalAccountUrl(pfRaw: string, handleRaw: string, id?: string, fallbackUrl?: string): string | undefined {
  const pf = normalizePlatformId(pfRaw);
  const h = handleRaw.trim().replace(/^@+/, "");
  if (!h) return fallbackUrl;
  if (pf === "x") return `https://x.com/${h}`;
  if (pf === "github") return `https://github.com/${h}`;
  if (pf === "ins") return `https://www.instagram.com/${h}`;
  if (pf === "bsky") return `https://bsky.app/profile/${h}`;
  if (pf === "mastodon") {
    const parts = h.split("@");
    if (parts.length === 2 && parts[0] && parts[1]) return `https://${parts[1].toLowerCase()}/@${parts[0]}`;
    return fallbackUrl ?? `https://mastodon.social/@${h}`;
  }
  if (pf === "wx") {
    const bizFromId = id ? decodeWechatBiz(id)?.biz : undefined;
    const uinMatch = /^biz-(\d{5,20})$/i.exec(h);
    const biz = bizFromId ?? (uinMatch?.[1] ? encodeWechatUinToBiz(uinMatch[1]) : undefined);
    if (biz) return `https://mp.weixin.qq.com/mp/profile_ext?action=home&__biz=${biz}#wechat_redirect`;
    return fallbackUrl;
  }
  if (pf === "xhs") return /^[0-9a-f]{16,32}$/i.test(h) ? `https://www.xiaohongshu.com/user/profile/${h.toLowerCase()}` : fallbackUrl;
  if (pf === "bili") return /^\d+$/.test(h) ? `https://space.bilibili.com/${h}` : fallbackUrl;
  if (pf === "zhihu") return `https://www.zhihu.com/people/${h}`;
  if (pf === "youtube") return h.startsWith("UC") ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${h}`;
  if (pf === "farcaster") return `https://warpcast.com/${h}`;
  if (pf === "telegram") return `https://t.me/${h}`;
  if (pf === "substack") return h.endsWith(".substack.com") ? `https://${h.toLowerCase()}` : `https://${h.toLowerCase()}.substack.com`;
  if (pf === "web") return fallbackUrl ?? `https://${h.replace(/^https?:\/\//, "")}`;
  return fallbackUrl;
}

export const UNLINKED_ACCOUNT_TARGET = "__accounts__";

export function identityKeyOf(pfRaw: string, handleRaw: string): string {
  const pf = normalizePlatformId(pfRaw);
  const h = handleRaw.trim().replace(/^@+/, "").toLowerCase();
  return `${pf}:${h}`;
}

export function cityAccountRecordKey(pfRaw: string, handleRaw: string): string {
  const pf = normalizePlatformId(pfRaw);
  const norm = handleRaw.trim().replace(/^@+/, "").toLowerCase();
  const safe = norm.replace(/[^a-z0-9._-]/g, (c) => `~${(c.codePointAt(0) ?? 0).toString(16)}~`);
  return `acct~${pf}~${safe}`.slice(0, 240);
}

function buildStandardAccount(
  pfRaw: string,
  handleRaw: string,
  opts: { readonly id?: string; readonly url?: string; readonly mode?: EchoAccountMode; readonly trust?: EchoIdentityTrust } = {},
): EchoStandardAccount {
  const pf = normalizePlatformId(pfRaw);
  const handle = handleRaw.trim().replace(/^@+/, "");
  const acct = toAcctUri(pf, handle);
  const url = canonicalAccountUrl(pf, handle, opts.id, opts.url);
  const mode = opts.mode ?? defaultModeForPlatform(pf);
  return {
    pf,
    handle,
    acct,
    ...(opts.id ? { id: opts.id } : {}),
    ...(url ? { url } : {}),
    mode,
    ...(opts.trust ? { trust: opts.trust } : {}),
  };
}

function platformFromAcctHost(hostRaw: string, userPart: string): { readonly pf: string; readonly handle: string } {
  const host = hostRaw.toLowerCase().replace(/^www\./, "");
  if (host === "x.com" || host === "twitter.com") return { pf: "x", handle: userPart };
  if (host === "github.com") return { pf: "github", handle: userPart };
  if (host === "instagram.com") return { pf: "ins", handle: userPart };
  if (host === "mp.weixin.qq.com" || host === "weixin.qq.com") return { pf: "wx", handle: userPart };
  if (host === "bsky.social" || host === "bsky.app") {
    return { pf: "bsky", handle: userPart.includes(".") ? userPart : `${userPart}.bsky.social` };
  }
  if (host === "xiaohongshu.com") return { pf: "xhs", handle: userPart };
  if (host === "bilibili.com" || host === "space.bilibili.com") return { pf: "bili", handle: userPart };
  if (host === "douyin.com") return { pf: "douyin", handle: userPart };
  if (host === "zhihu.com") return { pf: "zhihu", handle: userPart };
  if (host === "weibo.com") return { pf: "weibo", handle: userPart };
  if (host === "youtube.com") return { pf: "youtube", handle: userPart };
  if (host === "farcaster.xyz" || host === "warpcast.com") return { pf: "farcaster", handle: userPart };
  if (host === "reddit.com") return { pf: "reddit", handle: userPart };
  if (host === "news.ycombinator.com") return { pf: "hn", handle: userPart };
  if (host === "t.me" || host === "telegram.me") return { pf: "telegram", handle: userPart };
  if (host === "xiaoyuzhoufm.com") return { pf: "xyz", handle: userPart };
  if (host === "substack.com" || host.endsWith(".substack.com")) {
    return { pf: "substack", handle: host.endsWith(".substack.com") ? host : userPart };
  }
  if (userPart === "site") return { pf: "web", handle: host };
  return { pf: "mastodon", handle: `${userPart}@${host}` };
}

function parseAcctUri(raw: string): EchoStandardAccount | undefined {
  const clean = raw.trim().replace(/^acct:/i, "");
  const at = clean.lastIndexOf("@");
  if (at <= 0 || at === clean.length - 1) return undefined;
  const userPart = clean.slice(0, at).trim();
  const hostPart = clean
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (!userPart || !hostPart || /\s/.test(userPart) || /\s/.test(hostPart)) return undefined;
  const mapped = platformFromAcctHost(hostPart, userPart);
  if (mapped.pf === "ins" && !instagramHandle(mapped.handle)) return undefined;
  const uinMatch = mapped.pf === "wx" ? /^biz-(\d{5,20})$/i.exec(mapped.handle) : null;
  const biz = uinMatch?.[1] ? encodeWechatUinToBiz(uinMatch[1]) : undefined;
  return buildStandardAccount(mapped.pf, mapped.handle, { ...(biz ? { id: biz } : {}) });
}

const RESERVED_IG_SEGMENTS = new Set(["p", "reel", "reels", "stories", "explore", "accounts", "direct", "tv", "share", "about"]);
const RESERVED_X_SEGMENTS = new Set(["i", "home", "explore", "search", "notifications", "messages", "settings", "compose"]);

function instagramHandle(value: string): boolean {
  return /^(?!.*\.\.)(?!\.)[a-z0-9._]{1,30}(?<!\.)$/i.test(value) && !RESERVED_IG_SEGMENTS.has(value.toLowerCase());
}

export function normalizeAccountInput(raw: string): { readonly handle?: EchoStandardAccount; readonly domain?: string } {
  const trimmed = raw.trim();
  const clean = /^(?:(?:www|m)\.)?instagram\.com\//i.test(trimmed) ? `https://${trimmed}` : trimmed;
  if (!clean) return {};

  if (/^acct:/i.test(clean)) {
    const parsed = parseAcctUri(clean);
    return parsed ? { handle: parsed } : {};
  }

  const fedMatch = /^@?([A-Za-z0-9_.-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/.exec(clean);
  if (fedMatch?.[1] && fedMatch[2]) {
    const parsed = parseAcctUri(`acct:${fedMatch[1]}@${fedMatch[2]}`);
    return parsed ? { handle: parsed } : {};
  }

  if (/^https?:\/\//i.test(clean)) {
    try {
      const u = new URL(clean);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const segs = u.pathname.split("/").filter(Boolean);

      if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") {
        const h = segs[0]?.replace(/^@/, "");
        if (h && !RESERVED_X_SEGMENTS.has(h.toLowerCase())) {
          return { handle: buildStandardAccount("x", h, { url: `https://x.com/${h}` }) };
        }
        return {};
      }

      if (host === "instagram.com" || host === "m.instagram.com") {
        const h = segs[0]?.replace(/^@/, "");
        if (h && instagramHandle(h) && (segs.length === 1 || (segs.length === 2 && segs[1] === "reels"))) {
          return { handle: buildStandardAccount("ins", h, { url: `https://www.instagram.com/${h}` }) };
        }
        return {};
      }

      if (host === "github.com" && segs[0]) {
        return { handle: buildStandardAccount("github", segs[0], { url: `https://github.com/${segs[0]}` }) };
      }

      if (host === "bsky.app" && segs[0] === "profile" && segs[1]) {
        const h = segs[1].replace(/^@/, "");
        return { handle: buildStandardAccount("bsky", h, { url: `https://bsky.app/profile/${h}` }) };
      }

      if (host === "mp.weixin.qq.com" || host === "weixin.qq.com") {
        const bizRaw = u.searchParams.get("__biz");
        if (bizRaw) {
          const decoded = decodeWechatBiz(bizRaw);
          if (decoded) {
            return {
              handle: buildStandardAccount("wx", `biz-${decoded.uin}`, {
                id: decoded.biz,
                mode: "auto",
              }),
            };
          }
        }
        const gh = u.searchParams.get("username") ?? u.searchParams.get("wx_user");
        if (gh && /^gh_[a-z0-9]+$/i.test(gh)) {
          return { handle: buildStandardAccount("wx", gh.toLowerCase(), { id: gh.toLowerCase(), mode: "auto" }) };
        }
        return {};
      }

      if (host === "xiaohongshu.com" || host === "xhslink.com") {
        const uid = segs[0] === "user" && segs[1] === "profile" ? segs[2] : segs.at(-1);
        if (uid) return { handle: buildStandardAccount("xhs", uid, { id: uid, url: clean, mode: "link_only" }) };
      }

      if (host === "xiaoyuzhoufm.com" && segs.at(-1)) {
        const id = segs.at(-1) ?? "";
        return { handle: buildStandardAccount("xyz", id, { id, url: clean, mode: "link_only" }) };
      }

      if ((host === "bilibili.com" || host === "space.bilibili.com") && segs[0]) {
        const mid = host === "space.bilibili.com" ? segs[0] : (segs.at(-1) ?? segs[0]);
        return { handle: buildStandardAccount("bili", mid, { id: mid, url: `https://space.bilibili.com/${mid}`, mode: "link_only" }) };
      }

      if (host === "zhihu.com" && (segs[0] === "people" || segs[0] === "org") && segs[1]) {
        return {
          handle: buildStandardAccount("zhihu", segs[1], {
            id: segs[1],
            url: `https://www.zhihu.com/${segs[0]}/${segs[1]}`,
            mode: "link_only",
          }),
        };
      }

      if ((host === "youtube.com" || host === "m.youtube.com") && segs[0]) {
        const h = segs[0] === "channel" && segs[1] ? segs[1] : segs[0].replace(/^@/, "");
        return { handle: buildStandardAccount("youtube", h, { ...(segs[0] === "channel" && segs[1] ? { id: segs[1] } : {}), url: clean }) };
      }

      if ((host === "warpcast.com" || host === "farcaster.xyz") && segs[0]) {
        const h = segs[0].replace(/^@/, "");
        return { handle: buildStandardAccount("farcaster", h, { url: `https://warpcast.com/${h}` }) };
      }

      if ((host === "t.me" || host === "telegram.me") && segs[0]) {
        const h = segs[0].replace(/^@/, "");
        return { handle: buildStandardAccount("telegram", h, { url: `https://t.me/${h}`, mode: "link_only" }) };
      }

      if (host === "substack.com" || host.endsWith(".substack.com")) {
        const sub = host.endsWith(".substack.com") ? host : (segs[0]?.replace(/^@/, "") ?? host);
        return {
          handle: buildStandardAccount("substack", sub, { url: clean, mode: "link_only" }),
          ...(host.endsWith(".substack.com") ? { domain: host } : {}),
        };
      }

      if (segs[0]?.startsWith("@") && segs[0].length > 1) {
        const user = segs[0].slice(1);
        return {
          handle: buildStandardAccount("mastodon", `${user}@${host}`, {
            url: `https://${host}/@${user}`,
            mode: "auto",
          }),
        };
      }

      if (isPublicPlatformHost(host)) {
        return {};
      }

      return {
        handle: buildStandardAccount("web", host, { url: clean, mode: "link_only" }),
        domain: host,
      };
    } catch {
      return {};
    }
  }

  const prefixed = /^([a-z]{1,16}):(.+)$/i.exec(clean);
  if (prefixed?.[1] && prefixed[2] && prefixed[1].toLowerCase() !== "http" && prefixed[1].toLowerCase() !== "https") {
    const pf = normalizePlatformId(prefixed[1]);
    const val = prefixed[2].trim().replace(/^@+/, "");
    if (pf === "ins" && !instagramHandle(val)) return {};
    if (val) {
      return {
        handle: buildStandardAccount(pf, val, {
          ...(pf === "wx" && /^gh_[a-z0-9]+$/i.test(val) ? { id: val.toLowerCase() } : {}),
        }),
      };
    }
  }

  if (/^gh_[a-z0-9]+$/i.test(clean)) {
    return { handle: buildStandardAccount("wx", clean.toLowerCase(), { id: clean.toLowerCase(), mode: "auto" }) };
  }

  if (clean.endsWith(".bsky.social")) {
    const h = clean.replace(/^@/, "").toLowerCase();
    return { handle: buildStandardAccount("bsky", h) };
  }

  if (clean.includes(".") && !clean.startsWith("@")) {
    const dom =
      clean
        .split("/")[0]
        ?.toLowerCase()
        .replace(/^www\./, "") ?? "";
    if (!dom || isPublicPlatformHost(dom)) return {};
    const pf = dom.endsWith(".substack.com") ? "substack" : "web";
    return {
      handle: buildStandardAccount(pf, dom, { url: `https://${dom}`, mode: "link_only" }),
      domain: dom,
    };
  }

  const h = clean.replace(/^@+/, "").trim();
  return h ? { handle: buildStandardAccount("x", h) } : {};
}

export function normalizeStoredHandle(raw: {
  readonly pf: string;
  readonly handle: string;
  readonly acct?: string;
  readonly id?: string;
  readonly url?: string;
  readonly mode?: EchoAccountMode;
  readonly trust?: EchoIdentityTrust;
}): EchoStandardAccount {
  if (normalizePlatformId(raw.pf) === "web" && raw.url) {
    const reParsed = normalizeAccountInput(raw.url);
    if (reParsed.handle && reParsed.handle.pf !== "web") {
      return {
        ...reParsed.handle,
        ...(raw.trust ? { trust: raw.trust } : {}),
      };
    }
  }
  const pf = normalizePlatformId(raw.pf);
  const handle = raw.handle.trim().replace(/^@+/, "");
  const canonicalUrl = canonicalAccountUrl(pf, handle, raw.id, raw.url);
  return {
    pf,
    handle,
    acct: raw.acct?.trim() || toAcctUri(pf, handle),
    ...(raw.id ? { id: raw.id } : {}),
    ...(canonicalUrl ? { url: canonicalUrl } : {}),
    mode: pf === "ins" ? "auto" : (raw.mode ?? defaultModeForPlatform(pf)),
    ...(raw.trust ? { trust: raw.trust } : {}),
  };
}
