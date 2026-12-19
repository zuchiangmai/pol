import {
  CohortExprSchema,
  creatorFields,
  type Infer,
  local,
  type PostNoteRecord,
  PostNotes as PublishedPosts,
  record,
  type Schema,
  s,
  utf8,
} from "@pol/app-kit";
import { CAT_MAX, NOTE_MAX } from "./model.ts";

const words = (max: number, count: number) => s.array(s.string(max), count);

const StanceSchema = s.oneOf("support", "extend", "critique", "question");
const AccountModeSchema = s.oneOf("auto", "link_only");
const IdentityTrustSchema = s.oneOf("self", "steward", "observed");
const ActivityKindSchema = s.oneOf("post", "quote", "reply", "repost");

const ProcessStepSchema = s.object({
  id: s.string(32),
  date: s.string(24),
  title: s.string(80),
  desc: s.optional(s.string(240)),
});
export type ProcessStepBody = Infer<typeof ProcessStepSchema>;

const ViewpointSchema = s.object({
  id: s.string(32),
  stance: StanceSchema,
  title: s.string(100),
  desc: s.optional(s.string(280)),
});
export type ViewpointBody = Infer<typeof ViewpointSchema>;

const CreatorHandleSchema = s.object({
  pf: s.string(24),
  handle: s.string(160),
  acct: s.optional(s.string(260)),
  id: s.optional(s.string(160)),
  url: s.optional(s.string(600)),
  mode: s.optional(AccountModeSchema),
  trust: s.optional(IdentityTrustSchema),
});
export type CreatorHandleBody = Infer<typeof CreatorHandleSchema>;

const IdentitySchema = s.object({
  pf: s.string(24),
  handle: s.string(160),
  acct: s.string(260),
  id: s.optional(s.string(160)),
  url: s.optional(s.string(600)),
  actorDid: s.optional(s.string(256)),
  actorName: s.optional(s.string(120)),
  mode: s.optional(AccountModeSchema),
  trust: s.optional(IdentityTrustSchema),
  off: s.optional(s.boolean()),
});
export const Identities = record("echo/identity", IdentitySchema);

const WatchCommon = {
  title: s.text(120),
  about: s.optional(s.string(500)),
  terms: s.array(s.string(60), 12),
  exclude: s.optional(words(60, 16)),
  queries: s.optional(words(100, 8)),
  sources: s.optional(words(24, 30)),
  stewards: s.optional(words(256, 24)),
  stewardRoles: s.optional(words(80, 12)),
  stewardCohort: s.optional(CohortExprSchema),
  off: s.optional(s.boolean()),
};

const EventWatchSchema = s.object({
  ...WatchCommon,
  kind: s.oneOf("event"),
  start: s.int(),
  end: s.optional(s.int()),
  eventRef: s.optional(s.string(600)),
  place: s.optional(s.string(120)),
  speakers: s.optional(words(60, 12)),
  cat: s.optional(s.string(CAT_MAX)),
  steps: s.optional(s.array(ProcessStepSchema, 12)),
  viewpoints: s.optional(s.array(ViewpointSchema, 8)),
});

const CreatorWatchSchema = s.object({
  ...WatchCommon,
  kind: s.oneOf("creator"),
  roleLabel: s.optional(s.string(40)),
  did: s.optional(s.string(256)),
  handles: s.array(CreatorHandleSchema, 24),
  domains: s.optional(words(120, 8)),
  memberCohort: s.optional(CohortExprSchema),
});

export type WatchBody = Infer<typeof EventWatchSchema> | Infer<typeof CreatorWatchSchema>;
const WatchSchema: Schema<WatchBody> = {
  is: (x): x is WatchBody => EventWatchSchema.is(x) || CreatorWatchSchema.is(x),
};
export const Watches = record("echo/watch", WatchSchema);

const DraftSchema = s.object({
  steps: s.optional(s.array(ProcessStepSchema, 12)),
  viewpoints: s.optional(s.array(ViewpointSchema, 8)),
});
const Drafts = record("echo/draft", DraftSchema);
export type DraftBody = Infer<typeof DraftSchema>;

const SeedSchema = s.object({
  cat: s.optional(s.string(CAT_MAX)),
  tags: s.optional(words(60, 8)),
  exclude: s.optional(words(60, 16)),
  accounts: s.optional(words(120, 16)),
  links: s.optional(words(600, 8)),
  queries: s.optional(words(80, 8)),
  sources: s.optional(words(24, 30)),
  steps: s.optional(s.array(ProcessStepSchema, 12)),
  viewpoints: s.optional(s.array(ViewpointSchema, 8)),
});
export const Seeds = record("echo/seed", SeedSchema);
type SeedBody = Infer<typeof SeedSchema>;

const SnapPair: Schema<readonly [string, number]> = {
  is: (x): x is readonly [string, number] =>
    Array.isArray(x) &&
    x.length === 2 &&
    typeof x[0] === "string" &&
    x[0].length <= 16 &&
    typeof x[1] === "number" &&
    Number.isSafeInteger(x[1]),
};
const SnapEntry = s.object({
  at: s.int(),
  n: s.optional(s.array(SnapPair, 8)),
  views: s.optional(s.int()),
  floor: s.optional(s.boolean()),
  gone: s.optional(s.boolean()),
});
export type SnapBody = Infer<typeof SnapEntry>;

const MentionSchema = s.object({
  of: s.string(600),
  targets: s.optional(words(600, 32)),
  url: s.string(2000),
  pf: s.string(24),
  kind: s.optional(ActivityKindSchema),
  at: s.optional(s.int()),
  author: s.optional(s.string(120)),
  authorId: s.optional(s.string(160)),
  role: s.optional(s.oneOf("own", "org", "person")),
  title: s.optional(s.string(200)),
  quote: s.optional(s.string(300)),
  via: s.oneOf("hand", "search", "post", "backlink"),
  q: s.optional(s.string(120)),
  ai: s.optional(s.oneOf("y", "u", "n")),
  stance: s.optional(StanceSchema),
  step: s.optional(s.string(32)),
  topic: s.optional(s.string(32)),
  replyTo: s.optional(s.string(200)),
  workRef: s.optional(s.string(600)),
  event: s.optional(s.string(600)),
  from: s.optional(words(600, 16)),
  snaps: s.optional(s.array(SnapEntry, 12)),
});
const Mentions = record("echo/mention", MentionSchema);
export type MentionBody = Infer<typeof MentionSchema>;

const JudgeSchema = s.object({
  v: s.oneOf("y", "n", "u"),
  role: s.optional(s.oneOf("own", "org", "person")),
  stance: s.optional(StanceSchema),
  step: s.optional(s.string(32)),
  topic: s.optional(s.string(32)),
  replyTo: s.optional(s.string(200)),
});
export const Judges = record("echo/judge", JudgeSchema);
export type JudgeBody = Infer<typeof JudgeSchema>;

const CatSchema = s.object({ cat: s.string(CAT_MAX) });
const Cats = record("echo/cat", CatSchema);
type CatBody = Infer<typeof CatSchema>;

const LegacyPlanSchema = s.object({
  terms: words(60, 8),
  accounts: words(60, 8),
  links: words(600, 8),
  queries: words(80, 8),
  sources: words(24, 40),
  cat: s.optional(s.string(CAT_MAX)),
});
const Plans = record("echo/plan", LegacyPlanSchema);
type LegacyPlanBody = Infer<typeof LegacyPlanSchema>;

const LiveSaySchema = s.object({ event: s.string(600), text: s.text(280) });
const LiveSays = record("live/say", LiveSaySchema);
export type LiveSayBody = Infer<typeof LiveSaySchema>;

const LiveLeans = record("live/lean", s.object({}));
const LiveHides = record("live/hide", s.object({}));

const ArcCommentSchema = s.object({ item: s.string(600), text: s.text(2000) });
const ArcComments = record("arc/comment", ArcCommentSchema);
export type ArcCommentBody = Infer<typeof ArcCommentSchema>;

const ArcConnectSchema = s.object({ chan: s.string(600), to: s.string(600), off: s.optional(s.boolean()) });
const ArcConnects = record("arc/connect", ArcConnectSchema);
export type ArcConnectBody = Infer<typeof ArcConnectSchema>;

const PostReceipt = s.object({
  platform: s.string(24),
  url: s.string(2000),
  handle: s.optional(s.string(120)),
});
const LegacyNote = s.object({
  ...creatorFields,
  text: s.string(20_000),
  channel: s.optional(s.string(40)),
  event: s.optional(s.string(600)),
  receipts: s.optional(s.array(PostReceipt, 16)),
});
export type PostNoteBody = PostNoteRecord | Infer<typeof LegacyNote>;
const PostNotes = record("post/note", {
  is: (body): body is PostNoteBody => PublishedPosts.fits(body) || (LegacyNote.is(body) && !("segments" in body)),
});

export function postText(body: PostNoteBody): string {
  return body.text || ("segments" in body ? body.segments.join("\n\n") : "");
}

export const Prefs = local(
  "echo/pref",
  s.object({
    period: s.optional(s.oneOf("30d", "90d", "all")),
    sort: s.optional(s.oneOf("start", "came", "city", "out")),
    intro: s.optional(s.boolean()),
    dismissedJobAt: s.optional(s.int()),
  }),
);

const NoteSchema = s.object({ text: s.string(NOTE_MAX), ...creatorFields, from: s.optional(s.array(s.text(600), 60)) });
export type LocalNote = Infer<typeof NoteSchema>;
export const Notes = local("echo/note", NoteSchema);

export const SnapCache = local(
  "echo/cache",
  s.object({
    raw: s.string(8_000_000),
    me: s.optional(s.string(256)),
    at: s.int(),
  }),
);

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;

export function sha256Hex20(text: string): string {
  const msg = utf8(text);
  const bitLen = msg.length * 8;
  const padLen = ((msg.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const hi = Math.floor(bitLen / 0x1_0000_0000);
  const lo = bitLen >>> 0;
  buf[padLen - 8] = (hi >>> 24) & 0xff;
  buf[padLen - 7] = (hi >>> 16) & 0xff;
  buf[padLen - 6] = (hi >>> 8) & 0xff;
  buf[padLen - 5] = hi & 0xff;
  buf[padLen - 4] = (lo >>> 24) & 0xff;
  buf[padLen - 3] = (lo >>> 16) & 0xff;
  buf[padLen - 2] = (lo >>> 8) & 0xff;
  buf[padLen - 1] = lo & 0xff;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = (((buf[p] ?? 0) << 24) | ((buf[p + 1] ?? 0) << 16) | ((buf[p + 2] ?? 0) << 8) | (buf[p + 3] ?? 0)) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  const hex = [h0, h1, h2].map((v) => v.toString(16).padStart(8, "0")).join("");
  return hex.slice(0, 20);
}

const TRACKING = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "spm",
  "spm_id_from",
  "from_spmid",
  "vd_source",
  "xhsshare",
  "xsec_token",
  "xsec_source",
  "app_platform",
  "app_version",
  "share_from_user_hidden",
  "s",
  "t",
  "fbclid",
  "gclid",
  "igsh",
  "igshid",
  "ref",
  "ref_src",
  "chksm",
  "scene",
  "sessionid",
  "subscene",
  "clicktime",
  "enterid",
  "ascene",
  "pass_ticket",
  "wx_header",
]);

interface ParsedLocalUrl {
  readonly key: string;
  readonly url: string;
  readonly pf: string;
}

export function parseUrlLocally(rawUrl: string): ParsedLocalUrl | undefined {
  const trimmed = rawUrl.trim();
  const extracted = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : (/https?:\/\/\S+/i.exec(trimmed)?.[0]?.replace(/[，。！？；：）”’】》>,.!?;:)\]]+$/u, "") ?? "");
  if (!extracted) return undefined;
  let u: URL;
  try {
    u = new URL(extracted);
  } catch {
    return undefined;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) {
    if (TRACKING.has(k.toLowerCase()) || k.toLowerCase().startsWith("utm_")) u.searchParams.delete(k);
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "") || "/";

  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com" || host === "fxtwitter.com" || host === "vxtwitter.com") {
    const m = /^\/([^/]+)\/status(?:es)?\/(\d{8,25})/.exec(path);
    if (m?.[2]) return { key: `x:${m[2]}`, url: `https://x.com/${m[1] === "i" ? "i/web" : m[1]}/status/${m[2]}`, pf: "x" };
    return { key: `x:${sha256Hex20(u.href)}`, url: u.href, pf: "x" };
  }
  if (host === "bsky.app") {
    const m = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)/i.exec(path);
    if (m?.[1] && m[2]) {
      return {
        key: `bsky:${m[1].toLowerCase().replace(/[^a-z0-9._-]/g, "_")}_${m[2]}`,
        url: `https://bsky.app/profile/${m[1]}/post/${m[2]}`,
        pf: "bsky",
      };
    }
    return { key: `bsky:${sha256Hex20(u.href)}`, url: u.href, pf: "bsky" };
  }
  if (host === "warpcast.com" || host === "farcaster.xyz") {
    const m = /^\/([^/]+)\/(0x[0-9a-f]{6,64})/i.exec(path);
    if (m?.[1] && m[2])
      return { key: `farcaster:${m[2].toLowerCase()}`, url: `https://warpcast.com/${m[1]}/${m[2].toLowerCase()}`, pf: "farcaster" };
    return { key: `farcaster:${sha256Hex20(u.href)}`, url: u.href, pf: "farcaster" };
  }
  if (host === "news.ycombinator.com") {
    const id = u.searchParams.get("id");
    if (id && /^\d+$/.test(id)) return { key: `hn:${id}`, url: `https://news.ycombinator.com/item?id=${id}`, pf: "hn" };
    return { key: `hn:${sha256Hex20(u.href)}`, url: u.href, pf: "hn" };
  }
  if (host === "github.com") {
    const m = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(issues|pull|discussions)\/(\d+))?/.exec(path);
    if (m?.[1] && m[2]) {
      const slug = `${m[1].toLowerCase()}_${m[2].toLowerCase()}${m[4] ? `_${m[4]}` : ""}`;
      return { key: `github:${slug}`, url: u.href, pf: "github" };
    }
    return { key: `github:${sha256Hex20(u.href)}`, url: u.href, pf: "github" };
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    const vid =
      host === "youtu.be" ? path.slice(1).split("/")[0] : (u.searchParams.get("v") ?? /^\/shorts\/([A-Za-z0-9_-]{6,16})/.exec(path)?.[1]);
    if (vid && /^[A-Za-z0-9_-]{6,16}$/.test(vid))
      return { key: `youtube:${vid}`, url: `https://www.youtube.com/watch?v=${vid}`, pf: "youtube" };
    return { key: `youtube:${sha256Hex20(u.href)}`, url: u.href, pf: "youtube" };
  }
  if (host === "reddit.com" || host === "old.reddit.com") {
    const m = /\/comments\/([a-z0-9]{5,12})/i.exec(path);
    if (m?.[1]) return { key: `reddit:${m[1].toLowerCase()}`, url: u.href, pf: "reddit" };
    return { key: `reddit:${sha256Hex20(u.href)}`, url: u.href, pf: "reddit" };
  }
  if (host === "xiaohongshu.com" || host === "xhslink.com") {
    const m = /^\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i.exec(path);
    if (m?.[1]) return { key: `xhs:${m[1].toLowerCase()}`, url: `https://www.xiaohongshu.com/explore/${m[1].toLowerCase()}`, pf: "xhs" };
    return { key: `xhs:${sha256Hex20(u.href)}`, url: u.href, pf: "xhs" };
  }
  if (host === "mp.weixin.qq.com") {
    const sn = u.searchParams.get("sn");
    if (sn && /^[0-9a-f]{16,64}$/i.test(sn)) {
      const biz = u.searchParams.get("__biz");
      const mid = u.searchParams.get("mid");
      const idx = u.searchParams.get("idx");
      const parts: string[] = [];
      if (biz) parts.push(`__biz=${encodeURIComponent(biz).replace(/%3D/gi, "=")}`);
      if (mid) parts.push(`mid=${encodeURIComponent(mid)}`);
      if (idx) parts.push(`idx=${encodeURIComponent(idx)}`);
      parts.push(`sn=${sn.toLowerCase()}`);
      const canonical = `https://mp.weixin.qq.com/s?${parts.join("&")}`;
      return { key: `wx:${sn.toLowerCase().slice(0, 24)}`, url: canonical, pf: "wx" };
    }
    const sMatch = /^\/s\/([A-Za-z0-9_-]{8,40})/.exec(path);
    if (sMatch?.[1]) return { key: `wx:${sMatch[1]}`, url: `https://mp.weixin.qq.com/s/${sMatch[1]}`, pf: "wx" };
    return { key: `wx:${sha256Hex20(u.href)}`, url: u.href, pf: "wx" };
  }
  if (host === "weibo.com" || host === "m.weibo.cn") {
    const m = /^\/(?:\d+|detail|status)\/([A-Za-z0-9]{8,24})/.exec(path);
    if (m?.[1]) return { key: `weibo:${m[1]}`, url: u.href, pf: "weibo" };
    return { key: `weibo:${sha256Hex20(u.href)}`, url: u.href, pf: "weibo" };
  }
  if (host === "bilibili.com" || host === "m.bilibili.com" || host === "b23.tv") {
    const bv = /\/video\/(BV[0-9A-Za-z]{10})/.exec(path);
    if (bv?.[1]) return { key: `bili:${bv[1]}`, url: `https://www.bilibili.com/video/${bv[1]}`, pf: "bili" };
    return { key: `bili:${sha256Hex20(u.href)}`, url: u.href, pf: "bili" };
  }
  if (host === "douyin.com" || host === "v.douyin.com") {
    const m = /\/video\/(\d{10,25})/.exec(path);
    if (m?.[1]) return { key: `douyin:${m[1]}`, url: `https://www.douyin.com/video/${m[1]}`, pf: "douyin" };
    return { key: `douyin:${sha256Hex20(u.href)}`, url: u.href, pf: "douyin" };
  }
  if (host === "zhihu.com" || host === "zhuanlan.zhihu.com") {
    const p = /^\/p\/(\d+)/.exec(path)?.[1] ?? /\/answer\/(\d+)/.exec(path)?.[1];
    if (p) return { key: `zhihu:${p}`, url: u.href, pf: "zhihu" };
    return { key: `zhihu:${sha256Hex20(u.href)}`, url: u.href, pf: "zhihu" };
  }
  if (host === "instagram.com" || host === "m.instagram.com") {
    const m = /^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reel)\/([A-Za-z0-9_-]{5,24})(?:\/|$)/.exec(path);
    if (m?.[1]) return { key: `ins:${m[1]}`, url: u.href, pf: "ins" };
    return { key: `ins:${sha256Hex20(u.href)}`, url: u.href, pf: "ins" };
  }
  if (host === "xiaoyuzhoufm.com") {
    const m = /^\/(?:episode|podcast)\/([0-9a-fA-F]{12,32})/.exec(path);
    if (m?.[1]) return { key: `xyz:${m[1].toLowerCase()}`, url: u.href, pf: "xyz" };
    return { key: `xyz:${sha256Hex20(u.href)}`, url: u.href, pf: "xyz" };
  }
  if (host === "substack.com" || host.endsWith(".substack.com")) {
    return { key: `substack:${sha256Hex20(u.href)}`, url: u.href, pf: "substack" };
  }
  const masto = /^\/@[^/]+\/(\d{10,25})$/.exec(path);
  if (masto?.[1]) return { key: `mastodon:${host}_${masto[1]}`, url: u.href, pf: "mastodon" };

  return { key: `web:${sha256Hex20(u.href)}`, url: u.href, pf: "web" };
}
