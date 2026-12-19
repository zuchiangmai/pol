import { type Item, isCreditUrl, type Material, ref, type SitePage, shortCodeOfId, type Take } from "@pol/app-kit";
import { inferSentiment, liveSummaryOf, sentimentSummaryOf } from "./followup.ts";
import { identityKeyOf, isPlatformQuery } from "./identity.ts";
import type {
  EchoCategoryBand,
  EchoCityRipples,
  EchoCreatorDailyBin,
  EchoCreatorWorkView,
  EchoEvent,
  EchoEventReport,
  EchoIntervalStat,
  EchoMentionRole,
  EchoMentionView,
  EchoOutwardSummary,
  EchoPeriodKey,
  EchoPeriodSummary,
  EchoPlatformStat,
  EchoProcessStep,
  EchoSeed,
  EchoSnapPoint,
  EchoSpike,
  EchoStance,
  EchoTimelineBin,
  EchoTurnout,
  EchoVerdict,
  EchoViewpoint,
} from "./model.ts";
import {
  type ArcCommentBody,
  type ArcConnectBody,
  type DraftBody,
  type JudgeBody,
  type LiveSayBody,
  type MentionBody,
  type PostNoteBody,
  parseUrlLocally,
  postText,
  type SnapBody,
} from "./records.ts";

const DAY = 86_400_000;

export function dayOf(at: number, start: number, zone: number): number {
  const shift = zone * 60_000;
  return Math.floor((at + shift) / DAY) - Math.floor((start + shift) / DAY);
}

export function turnoutOf(
  start: number,
  joins: readonly { readonly by: string; readonly at: number }[],
  seen: readonly { readonly who: string; readonly how?: "scan" | "manual" | undefined }[],
  zone: number,
): EchoTurnout {
  const preJoins = joins.filter((j) => j.at <= start);
  const firstJoinAt = new Map<string, number>();
  for (const j of preJoins) {
    const prev = firstJoinAt.get(j.by);
    if (prev === undefined || j.at < prev) firstJoinAt.set(j.by, j.at);
  }
  const registered = new Set(firstJoinAt.keys());
  const came = new Set(seen.map((x) => x.who));
  const scan = new Set(seen.filter((x) => x.how === "scan").map((x) => x.who)).size;
  const people = new Set([...registered, ...came]);
  const walk = [...came].filter((who) => !registered.has(who)).length;
  const all = people.size;

  const addedByDay = new Map<number, number>();
  for (const ts of firstJoinAt.values()) {
    const d = Math.max(-14, Math.min(0, dayOf(ts, start, zone)));
    addedByDay.set(d, (addedByDay.get(d) ?? 0) + 1);
  }
  const regBins: { day: number; added: number; total: number }[] = [];
  let running = 0;
  for (let d = -14; d <= 0; d++) {
    const added = addedByDay.get(d) ?? 0;
    running += added;
    regBins.push({ day: d, added, total: running });
  }

  return {
    all,
    came: came.size,
    walk,
    scan,
    manual: came.size - scan,
    registered: registered.size,
    rate: registered.size > 0 ? (came.size - walk) / registered.size : null,
    absent: all - came.size,
    regBins,
  };
}

interface CityRippleContext {
  readonly residents: ReadonlySet<string>;
  readonly moderators: ReadonlySet<string>;
  readonly gardenHandleByDid: ReadonlyMap<string, string>;
  readonly liveSays: readonly Item<LiveSayBody>[];
  readonly liveLeans: readonly Item<object>[];
  readonly liveHides: readonly Item<object>[];
  readonly takes: readonly Take[];
  readonly archiveNotes: readonly { readonly ref: string; readonly kind: Material["kind"]; readonly url?: string; readonly at: number }[];
  readonly archiveFiles: readonly { readonly ref: string; readonly at: number }[];
  readonly archiveDecks?: readonly { readonly ref: string; readonly title?: string; readonly at: number }[];
  readonly archiveArticles?: readonly {
    readonly workKey: string;
    readonly refs: readonly string[];
    readonly title?: string;
    readonly at: number;
  }[];
  readonly arcComments: readonly Item<ArcCommentBody>[];
  readonly arcConnects: readonly Item<ArcConnectBody>[];
  readonly sitePages: readonly Item<SitePage>[];
  readonly postNotes: readonly Item<PostNoteBody>[];
}

interface ComputedCityRipples {
  readonly ripples: EchoCityRipples;
  readonly timestamps: readonly { readonly at: number; readonly label: string }[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts: readonly {
    readonly post?: EchoMentionView["post"];
    readonly by: string;
    readonly at: number;
    readonly text: string;
    readonly platform: string;
    readonly url: string;
    readonly handle?: string;
  }[];
}

function mentionsEventInText(text: string, eventId: string): boolean {
  if (!text) return false;
  if (text.includes(`/events/${eventId}`) || text.includes(`/events/${encodeURIComponent(eventId)}`)) return true;
  const tilde = eventId.indexOf("~");
  const shortKey = tilde >= 0 ? eventId.slice(tilde + 1) : "";
  if (shortKey.length >= 6 && text.includes(`/events/`) && text.includes(shortKey)) return true;
  const code = shortCodeOfId(eventId);
  return code.length >= 6 && text.includes(`/events/`) && text.toLowerCase().includes(code);
}

export function cityRipplesOf(event: EchoEvent, ctx: CityRippleContext): ComputedCityRipples {
  const timestamps: { at: number; label: string }[] = [];

  const hiddenSays = new Set(ctx.liveHides.filter((h) => ctx.moderators.has(h.by)).map((h) => h.key));
  const leanCount = new Map<string, number>();
  for (const lean of ctx.liveLeans) {
    leanCount.set(lean.key, (leanCount.get(lean.key) ?? 0) + 1);
  }
  const visibleSays = ctx.liveSays.filter((s) => s.body.event === event.id && ctx.residents.has(s.by) && !hiddenSays.has(ref(s.by, s.key)));
  let totalLeans = 0;
  let topQuestion: { text: string; leans: number; by: string; at: number } | null = null;
  for (const say of visibleSays) {
    const l = leanCount.get(ref(say.by, say.key)) ?? 0;
    totalLeans += l;
    timestamps.push({ at: say.at, label: say.body.text.slice(0, 32) });
    if (!topQuestion || l > topQuestion.leans || (l === topQuestion.leans && say.at < topQuestion.at)) {
      topQuestion = { text: say.body.text, leans: l, by: say.by, at: say.at };
    }
  }

  const eventTakes = ctx.takes.filter((t) => t.body.event === event.id && ctx.residents.has(t.by));
  let totalDurMs = 0;
  let transcribed = 0;
  let translated = 0;
  for (const t of eventTakes) {
    for (const part of t.body.parts ?? []) totalDurMs += part.dur;
    if (t.body.text !== undefined) transcribed += 1;
    if ((t.body.translations?.length ?? 0) > 0 || t.body.tr) translated += 1;
    timestamps.push({ at: t.at, label: t.body.title || "现场录音" });
  }

  const materialRefs = new Set<string>();
  const archivedUrls = new Set<string>();
  let notesCount = 0;
  let linksCount = 0;
  for (const m of ctx.archiveNotes) {
    materialRefs.add(m.ref);
    if (m.kind === "audio") continue;
    if (m.kind !== "link") notesCount += 1;
    else {
      linksCount += 1;
      if (m.url) {
        const parsed = parseUrlLocally(m.url);
        archivedUrls.add(parsed ? parsed.url : m.url.trim());
      }
    }
    timestamps.push({ at: m.at, label: "档案收录" });
  }
  for (const f of ctx.archiveFiles) {
    materialRefs.add(f.ref);
    timestamps.push({ at: f.at, label: "档案文件" });
  }
  const archiveDecks = ctx.archiveDecks ?? [];
  for (const d of archiveDecks) {
    materialRefs.add(d.ref);
    timestamps.push({ at: d.at, label: d.title || "档案回放" });
  }
  const archiveArticles = ctx.archiveArticles ?? [];
  for (const a of archiveArticles) {
    materialRefs.add(a.workKey);
    for (const r of a.refs) materialRefs.add(r);
    notesCount += 1;
    timestamps.push({ at: a.at, label: a.title || "档案纪要" });
  }
  const activeConnects = ctx.arcConnects.filter((c) => c.body.off !== true);
  for (const c of activeConnects) {
    if (c.body.chan === event.id) materialRefs.add(c.body.to);
  }
  const connectsCount = activeConnects.filter((c) => c.body.chan === event.id || materialRefs.has(c.body.to)).length;
  const eventComments = ctx.arcComments.filter((c) => materialRefs.has(c.body.item));
  for (const c of eventComments) timestamps.push({ at: c.at, label: "档案讨论" });

  const essays: {
    ref: string;
    by: string;
    handle?: string;
    slug: string;
    title: string;
    at: number;
  }[] = [];
  for (const p of ctx.sitePages) {
    if (!ctx.residents.has(p.by)) continue;
    if (!mentionsEventInText(p.body.text, event.id)) continue;
    const handle = ctx.gardenHandleByDid.get(p.by);
    essays.push({
      ref: ref(p.by, p.key),
      by: p.by,
      ...(handle ? { handle } : {}),
      slug: p.key,
      title: p.body.title,
      at: p.at,
    });
    timestamps.push({ at: p.at, label: p.body.title || "花园长文" });
  }

  const notes: {
    ref: string;
    by: string;
    text: string;
    at: number;
    receiptsCount: number;
  }[] = [];
  const postReceipts: {
    post?: EchoMentionView["post"];
    by: string;
    at: number;
    text: string;
    platform: string;
    url: string;
    handle?: string;
  }[] = [];
  for (const n of ctx.postNotes) {
    const text = postText(n.body);
    const matched = n.body.event === event.id || (!n.body.event && mentionsEventInText(text, event.id));
    if (!matched) continue;
    const recs = (n.body.receipts ?? []).filter((r) => isCreditUrl(r.url));
    notes.push({
      ref: ref(n.by, n.key),
      by: n.by,
      text: text.slice(0, 140),
      at: n.at,
      receiptsCount: recs.length,
    });
    timestamps.push({ at: n.at, label: "发布台分发" });
    for (const r of recs) {
      if (r.url) {
        postReceipts.push({
          by: n.by,
          at: n.at,
          text: text.slice(0, 180),
          ...("segments" in n.body ? { post: { ref: ref(n.by, n.key) } } : {}),
          platform: r.platform,
          url: r.url,
          ...(r.handle ? { handle: r.handle } : {}),
        });
      }
    }
  }

  const filesCount = ctx.archiveFiles.length + archiveDecks.length;
  const materialsCount = notesCount + linksCount + filesCount;
  const total = visibleSays.length + eventTakes.length + materialsCount + eventComments.length + essays.length + notes.length;
  const retained = eventTakes.length > 0 || materialsCount > 0 || essays.length > 0;

  return {
    ripples: {
      total,
      retained,
      live: {
        questions: visibleSays.length,
        leans: totalLeans,
        topQuestion,
      },
      tape: {
        takes: eventTakes.length,
        minutes: Math.max(0, Math.round(totalDurMs / 60_000)),
        transcribed,
        translated,
      },
      archive: {
        materials: materialsCount,
        notes: notesCount,
        links: linksCount,
        files: filesCount,
        comments: eventComments.length,
        connects: connectsCount,
      },
      garden: { essays },
      post: { notes },
    },
    timestamps,
    archivedUrls,
    postReceipts,
  };
}

function sumPairs(pairs: readonly (readonly [string, number])[] | undefined): number {
  if (!pairs) return 0;
  let sum = 0;
  for (const [, v] of pairs) sum += v;
  return sum;
}

export function retainMetrics(prev: SnapBody | undefined, observation: SnapBody): SnapBody {
  if (!prev) return observation;
  const missingViews = prev.views !== undefined && observation.views === undefined;
  return {
    ...observation,
    ...(missingViews ? { views: prev.views } : {}),
    ...(missingViews && prev.floor ? { floor: true } : {}),
    ...(prev.n ? { n: [...new Map([...prev.n, ...(observation.n ?? [])])].slice(-8) } : {}),
  };
}

function snapAtWindow(snaps: readonly SnapBody[], cutoffMs: number): SnapBody | undefined {
  if (snaps.length === 0) return undefined;
  let chosen: SnapBody | undefined;
  for (const s of snaps) {
    if (s.at <= cutoffMs) chosen = s;
  }
  return chosen ?? snaps[0];
}

interface TargetMentionFoldContext {
  readonly cityDid: string;
  readonly targetId: string;
  readonly start: number | null;
  readonly zone: number;
  readonly ownAccounts: readonly string[];
  readonly creatorAccounts?: readonly { readonly pf: string; readonly handle: string }[];
  readonly ownDomains?: readonly string[];
  readonly hostDids?: readonly string[];
  readonly managers: ReadonlySet<string>;
  readonly mentions: readonly Item<MentionBody>[];
  readonly judges: readonly Item<JudgeBody>[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts?: ComputedCityRipples["postReceipts"];
}

function urlMatchesOwnDomain(url: string, domains: readonly string[]): boolean {
  if (domains.length === 0) return false;
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return false;
  }
  return domains.some((d) => {
    const clean = d
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/.*$/, "");
    return clean.length > 0 && (host === clean || host.endsWith(`.${clean}`));
  });
}

function inferLocalStance(text: string): EchoStance {
  const lower = text.toLowerCase();
  if (/质疑|批评|反对|悬浮|泡沫|焦虑|担忧|收紧|退回|争议|bubble|critique|skeptic|panic|problem/.test(lower)) {
    return "critique";
  }
  if (/如何|怎么|追问|请问|是否|实测|清单|求证|question|how to|curious/.test(lower)) {
    return "question";
  }
  if (/延伸|反思|对比|精读|播客|拆解|视角|reflect|compare|essay/.test(lower)) {
    return "extend";
  }
  return inferSentiment(text) === "positive" ? "support" : "extend";
}

function wechatArticleAliases(mentions: readonly Item<MentionBody>[], trusted: (by: string) => boolean) {
  const articles = new Map<string, Set<string>>();
  for (const { key, body, by } of mentions) {
    if (body.pf !== "wx" || !key.startsWith("wx:") || body.kind === "reply" || body.kind === "repost" || body.replyTo || !trusted(by))
      continue;
    const parsed = parseUrlLocally(body.url);
    if (parsed?.pf !== "wx") continue;
    const keys = articles.get(parsed.key) ?? new Set<string>();
    keys.add(key);
    articles.set(parsed.key, keys);
  }
  const aliases = new Map<string, string>();
  for (const [canonical, keys] of articles) {
    const stored = keys.has(canonical) ? canonical : [...keys].sort()[0];
    if (!stored) continue;
    aliases.set(canonical, stored);
    for (const key of keys) aliases.set(key, stored);
  }
  return aliases;
}

export function foldMentionsForTarget(ctx: TargetMentionFoldContext): EchoMentionView[] {
  const { targetId, start, zone, managers, cityDid } = ctx;
  const names = ctx.creatorAccounts?.map((h) => h.handle) ?? ctx.ownAccounts;
  const ownAccounts = new Set(names.map((a) => a.trim().toLowerCase().replace(/^@/, "")).filter(Boolean));
  const creatorKeys = ctx.creatorAccounts && new Set(ctx.creatorAccounts.map((h) => identityKeyOf(h.pf, h.handle)));
  const matchesAccount = (pf: string, author: string) =>
    creatorKeys ? creatorKeys.has(identityKeyOf(pf, author)) : ownAccounts.has(author.trim().toLowerCase().replace(/^@/, ""));
  const ownDomains = ctx.ownDomains ?? [];
  const hostSet = new Set(ctx.hostDids ?? []);

  const mentions = ctx.mentions.filter((m) => m.body.of === targetId || m.body.targets?.includes(targetId));
  const trusted = (by: string) => by === cityDid || managers.has(by);
  const aliases = wechatArticleAliases(mentions, trusted);
  const storedKey = (key: string) => aliases.get(key) ?? key;
  const prefix = `${targetId}~`;
  const judgeByKey = new Map<string, Item<JudgeBody>>();
  for (const j of [...ctx.judges].sort((a, b) => a.at - b.at)) {
    if (!managers.has(j.by) || !j.key.startsWith(prefix)) continue;
    judgeByKey.set(storedKey(j.key.slice(prefix.length)), j);
  }

  const grouped = new Map<string, Item<MentionBody>[]>();
  for (const m of mentions) {
    if (m.body.kind === "repost") continue;
    if (
      m.body.pf === "x" &&
      m.body.via === "search" &&
      !m.body.kind &&
      !judgeByKey.has(m.key) &&
      /^\s*RT\s+@[a-z0-9_]+:/i.test(m.body.quote || m.body.title || "")
    )
      continue;
    const key = trusted(m.by) ? storedKey(m.key) : m.key;
    const list = grouped.get(key) ?? [];
    list.push(m);
    grouped.set(key, list);
  }

  const synthesized = new Map<string, { by: string; at: number; url: string; pf: string; author: string; quote: string }>();
  const linked = new Map<string, NonNullable<EchoMentionView["post"]>>();
  for (const r of ctx.postReceipts ?? []) {
    const parsed = parseUrlLocally(r.url);
    if (!parsed) continue;
    const key = storedKey(parsed.key);
    if (r.post && (!linked.has(key) || r.post.credited)) linked.set(key, r.post);
    if (grouped.has(key) || synthesized.has(key)) continue;
    synthesized.set(key, {
      by: r.by,
      at: r.at,
      url: parsed.url,
      pf: parsed.pf === "web" ? r.platform : parsed.pf,
      author: r.handle ?? "",
      quote: r.text,
    });
  }

  const out: EchoMentionView[] = [];
  const cutoff7d = start !== null ? start + 7 * DAY : Number.POSITIVE_INFINITY;

  for (const [key, records] of grouped) {
    const tier = (item: Item<MentionBody>): number =>
      item.by === cityDid ? 3 : managers.has(item.by) ? (item.body.via === "search" ? 2 : 4) : 1;
    const ordered = [...records].sort((a, b) => tier(a) - tier(b) || a.at - b.at);
    const primary = ordered.at(-1) as Item<MentionBody>;
    const earliest = [...records].sort((a, b) => a.at - b.at)[0] as Item<MentionBody>;

    const allSnaps: SnapBody[] = [];
    for (const r of records) {
      for (const sn of r.body.snaps ?? []) allSnaps.push(sn);
    }
    allSnaps.sort((a, b) => a.at - b.at);
    const dedupSnaps: (SnapBody & { readonly viewAt?: number })[] = [];
    for (const observation of allSnaps) {
      const prev = dedupSnaps.at(-1);
      const retained = retainMetrics(prev, observation);
      const sn = prev?.views !== undefined && observation.views === undefined ? { ...retained, viewAt: prev.viewAt ?? prev.at } : retained;
      if (prev && Math.abs(sn.at - prev.at) < 60_000) dedupSnaps[dedupSnaps.length - 1] = sn;
      else dedupSnaps.push(sn);
    }

    const latestSnap = dedupSnaps.at(-1);
    const firstSnap = dedupSnaps[0];
    const snap7d = snapAtWindow(dedupSnaps, cutoff7d);

    const judge = judgeByKey.get(key);
    const signedByManager = primary.by !== cityDid && managers.has(primary.by);
    const signedByCity = records.some((r) => r.by === cityDid);

    let verdict: EchoVerdict;
    if (judge) {
      verdict = judge.body.v;
    } else if (signedByManager || primary.body.via === "post") {
      verdict = "y";
    } else if (signedByCity) {
      verdict =
        creatorKeys && primary.body.via === "search" && primary.body.q && isPlatformQuery(primary.body.q) ? "n" : (primary.body.ai ?? "u");
    } else {
      verdict = "u";
    }

    const parsedCanonical = parseUrlLocally(primary.body.url);
    const canonicalUrl = parsedCanonical ? parsedCanonical.url : primary.body.url.trim();

    const instagram = primary.body.pf === "ins";
    const cityPost = instagram ? records.find((r) => r.by === cityDid)?.body : undefined;
    const candidate = (cityPost?.author || primary.body.author || "").trim();
    const authorClean = instagram && candidate === "Instagram" && !matchesAccount("ins", candidate) ? "" : candidate;
    const isBound = matchesAccount(primary.body.pf, authorClean);
    const inferredRole: EchoMentionRole =
      primary.body.role ??
      (isBound || urlMatchesOwnDomain(canonicalUrl, ownDomains) || records.some((r) => hostSet.has(r.by) && r.body.via === "post")
        ? "own"
        : "person");

    const coauthor =
      !isBound && cityPost?.role === "own" && cityPost.via === "search" && cityPost.q?.startsWith("ins:@")
        ? cityPost.q
            .slice(5)
            .split(",@")
            .find((name) => /^[A-Za-z0-9._]{1,30}$/.test(name) && matchesAccount("ins", name))
        : undefined;
    const wrongOwner =
      !coauthor && creatorKeys?.size && (instagram || primary.body.pf === "x") && inferredRole === "own" && authorClean && !isBound;
    const role: EchoMentionRole = judge?.body.role ?? (wrongOwner ? "person" : inferredRole);

    const pubAt = instagram ? (cityPost?.at ?? primary.body.at) : (primary.body.at ?? firstSnap?.at ?? earliest.at);
    const day = pubAt !== undefined && start !== null ? dayOf(pubAt, start, zone) : null;

    const pairs = latestSnap?.n ?? [];
    const eng = sumPairs(pairs);
    const firstEng = sumPairs(firstSnap?.n);
    const eng7d = start !== null ? (day !== null && day <= 7 ? sumPairs(snap7d?.n) : 0) : eng;
    const floor = latestSnap?.floor === true;
    const gone = latestSnap?.gone === true;
    const precision: "exact" | "floor" | "revisit" = floor ? "floor" : dedupSnaps.length >= 2 ? "revisit" : "exact";

    const stance = judge?.body.stance ?? primary.body.stance;
    const step = judge?.body.step ?? primary.body.step;
    const topic = judge?.body.topic ?? primary.body.topic;
    const autoX = primary.body.pf === "x" && primary.body.via === "search";
    const replyTo = judge?.body.replyTo ?? (autoX && primary.body.kind !== "reply" ? undefined : primary.body.replyTo);
    const cleanTitle = (primary.body.title ?? "").trim();
    const cleanQuote = (primary.body.quote ?? "").trim();
    const manual = judge?.body.stance ?? (primary.body.via === "hand" ? primary.body.stance : undefined);
    const sentiment = manual
      ? sentimentForStance(manual)
      : inferSentiment(`${cleanTitle} ${cleanQuote}`, autoX && stance === "support" ? undefined : stance, ownAccounts);
    const snapPoints: EchoSnapPoint[] = dedupSnaps.map((sn) => ({
      at: sn.at,
      eng: sumPairs(sn.n),
      ...(sn.views !== undefined ? { views: sn.views } : {}),
      ...(sn.viewAt !== undefined ? { viewAt: sn.viewAt } : {}),
    }));

    const post = linked.get(key);
    out.push({
      key,
      url: canonicalUrl,
      pf: primary.body.pf,
      ...(pubAt !== undefined ? { at: pubAt } : {}),
      ...(!instagram && primary.body.at === undefined ? { inferredAt: true } : {}),
      day,
      author: authorClean,
      ...(coauthor ? { coauthor } : {}),
      role,
      title: cleanTitle,
      quote: cleanQuote,
      via: primary.body.via,
      ...(post ? { post } : {}),
      ...(primary.body.q ? { q: primary.body.q } : {}),
      by: earliest.by,
      ...(primary.body.ai ? { ai: primary.body.ai } : {}),
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
      ...(stance ? { stance } : {}),
      sentiment,
      ...(step ? { step } : {}),
      ...(topic ? { topic } : {}),
      ...(replyTo ? { replyTo: storedKey(replyTo) } : {}),
      n: pairs,
      eng,
      eng7d,
      deltaEng: dedupSnaps.length >= 2 ? eng - firstEng : 0,
      ...(latestSnap?.views !== undefined ? { views: latestSnap.views } : {}),
      floor,
      gone,
      precision,
      ...(firstSnap ? { firstSnapAt: firstSnap.at } : {}),
      ...(latestSnap ? { lastSnapAt: latestSnap.at } : {}),
      snapCount: dedupSnaps.length,
      snaps: snapPoints,
      archived: ctx.archivedUrls.has(canonicalUrl),
    });
  }

  for (const [key, syn] of synthesized) {
    const judge = judgeByKey.get(key);
    const verdict: EchoVerdict = judge ? judge.body.v : "y";
    const isOwn = hostSet.has(syn.by) || matchesAccount(syn.pf, syn.author);
    const role: EchoMentionRole = judge?.body.role ?? (isOwn ? "own" : "person");
    const day = start !== null ? dayOf(syn.at, start, zone) : null;
    const synStance = judge?.body.stance;
    const post = linked.get(key);
    out.push({
      key,
      url: syn.url,
      pf: syn.pf,
      at: syn.at,
      day,
      author: syn.author,
      role,
      title: "",
      quote: syn.quote,
      via: "post",
      ...(post ? { post } : {}),
      by: syn.by,
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
      ...(synStance ? { stance: synStance } : {}),
      sentiment: synStance ? sentimentForStance(synStance) : inferSentiment(syn.quote),
      ...(judge?.body.step ? { step: judge.body.step } : {}),
      ...(judge?.body.topic ? { topic: judge.body.topic } : {}),
      ...(judge?.body.replyTo ? { replyTo: storedKey(judge.body.replyTo) } : {}),
      n: [],
      eng: 0,
      eng7d: 0,
      deltaEng: 0,
      floor: false,
      gone: false,
      precision: "exact",
      snapCount: 0,
      snaps: [],
      archived: ctx.archivedUrls.has(syn.url),
    });
  }

  return out.sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0));
}

interface MentionFoldContext {
  readonly cityDid: string;
  readonly event: EchoEvent;
  readonly zone: number;
  readonly seed: EchoSeed;
  readonly managers: ReadonlySet<string>;
  readonly mentions: readonly Item<MentionBody>[];
  readonly judges: readonly Item<JudgeBody>[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts: ComputedCityRipples["postReceipts"];
}

export function foldMentionsForEvent(ctx: MentionFoldContext): EchoMentionView[] {
  return foldMentionsForTarget({
    cityDid: ctx.cityDid,
    targetId: ctx.event.id,
    start: ctx.event.start,
    zone: ctx.zone,
    ownAccounts: ctx.seed.accounts,
    hostDids: ctx.event.hosts,
    managers: ctx.managers,
    mentions: ctx.mentions,
    judges: ctx.judges,
    archivedUrls: ctx.archivedUrls,
    postReceipts: ctx.postReceipts,
  });
}

export function timelineAndSpikes(
  start: number,
  ageDays: number,
  zone: number,
  confirmed: readonly EchoMentionView[],
  cityTimestamps: readonly { readonly at: number; readonly label: string }[],
): {
  readonly timeline: readonly EchoTimelineBin[];
  readonly before7Count: number;
  readonly after30Count: number;
  readonly spikes: readonly EchoSpike[];
} {
  const bins = new Map<
    number,
    {
      own: number;
      org: number;
      person: number;
      city: number;
      eng: number;
      bestLabel: string;
      bestScore: number;
      bestKey?: string;
    }
  >();
  for (let d = -7; d <= 30; d++) {
    bins.set(d, { own: 0, org: 0, person: 0, city: 0, eng: 0, bestLabel: "", bestScore: -1 });
  }

  let before7Count = 0;
  let after30Count = 0;

  for (const m of confirmed) {
    if (m.day === null) continue;
    if (m.day < -7) {
      before7Count += 1;
      continue;
    }
    if (m.day > 30) {
      after30Count += 1;
      continue;
    }
    const b = bins.get(m.day);
    if (!b) continue;
    if (m.role === "own") b.own += 1;
    else if (m.role === "org") b.org += 1;
    else b.person += 1;
    b.eng += m.eng;
    const score = m.eng + (m.role === "org" ? 50 : m.role === "person" ? 20 : 5);
    if (score > b.bestScore) {
      b.bestScore = score;
      b.bestLabel = m.author || m.title || m.pf;
      b.bestKey = m.key;
    }
  }

  for (const ct of cityTimestamps) {
    const d = dayOf(ct.at, start, zone);
    if (d < -7) {
      before7Count += 1;
      continue;
    }
    if (d > 30) {
      after30Count += 1;
      continue;
    }
    const b = bins.get(d);
    if (!b) continue;
    b.city += 1;
    if (10 > b.bestScore) {
      b.bestScore = 10;
      b.bestLabel = ct.label;
    }
  }

  const timeline: EchoTimelineBin[] = [];
  const spikeCandidates: (EchoSpike & { nonOwn: number; score: number })[] = [];
  for (let d = -7; d <= 30; d++) {
    const b = bins.get(d);
    if (!b) continue;
    const total = b.own + b.org + b.person + b.city;
    const nonOwn = b.org + b.person + b.city;
    const incomplete = d >= ageDays;
    timeline.push({
      day: d,
      incomplete,
      ownCount: b.own,
      orgCount: b.org,
      personCount: b.person,
      cityCount: b.city,
      total,
      eng: b.eng,
    });
    if (total > 0 && b.bestLabel) {
      spikeCandidates.push({
        day: d,
        count: total,
        nonOwn,
        score: b.bestScore,
        label: b.bestLabel.slice(0, 28),
        ...(b.bestKey ? { mentionKey: b.bestKey } : {}),
      });
    }
  }

  const pool = spikeCandidates.some((s) => s.nonOwn > 0) ? spikeCandidates.filter((s) => s.nonOwn > 0) : spikeCandidates;
  const spikes: EchoSpike[] = pool
    .sort((a, b) => b.nonOwn - a.nonOwn || b.count - a.count || b.score - a.score || Math.abs(a.day) - Math.abs(b.day))
    .slice(0, 3)
    .sort((a, b) => a.day - b.day)
    .map(({ day, count, label, mentionKey }) => ({
      day,
      count,
      label,
      ...(mentionKey ? { mentionKey } : {}),
    }));

  return { timeline, before7Count, after30Count, spikes };
}

export function outwardSummaryOf(mentions: readonly EchoMentionView[]): EchoOutwardSummary {
  const confirmed = mentions.filter((m) => m.verdict === "y");
  const external = confirmed.filter((m) => m.role !== "own");
  const ownMentions = confirmed.filter((m) => m.role === "own").length;
  const orgMentions = external.filter((m) => m.role === "org").length;
  const unsure = mentions.filter((m) => m.verdict === "u").length;

  const authorKeys = new Set(external.map((m) => `${m.pf}:${(m.author || m.key).toLowerCase()}`));
  const platforms = [...new Set(confirmed.map((m) => m.pf))];
  const eng = external.reduce((s, m) => s + m.eng, 0);
  const views = external.reduce((s, m) => s + (m.views ?? 0), 0);
  const viewsFloor = external.some((m) => m.floor && (m.views ?? 0) > 0);

  const ext7d = external.filter((m) => m.day !== null && m.day <= 7);
  const authors7d = new Set(ext7d.map((m) => `${m.pf}:${(m.author || m.key).toLowerCase()}`)).size;
  const eng7d = ext7d.reduce((s, m) => s + m.eng7d, 0);

  const byDay = new Map<number, number>();
  for (const m of external) {
    if (m.day !== null && m.day >= 0) byDay.set(m.day, (byDay.get(m.day) ?? 0) + 1);
  }
  const peak = [...byDay.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];

  const spark7d: number[] = [];
  for (let d = 0; d <= 7; d++) {
    spark7d.push(confirmed.filter((m) => m.day === d).length);
  }

  return {
    mentions: external.length,
    authors: authorKeys.size,
    ownMentions,
    orgMentions,
    platforms,
    eng,
    views,
    viewsFloor,
    unsure,
    mentions7d: ext7d.length,
    authors7d,
    eng7d,
    peakDay: peak ? peak[0] : null,
    spark7d,
  };
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return Math.round(a + (b - a) * (pos - lo));
}

function statOf(values: readonly number[]): EchoIntervalStat {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    q25: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    q75: quantile(sorted, 0.75),
  };
}

export function categoryBandOf(
  target: { readonly id: string; readonly cat: string },
  matureReports: readonly {
    readonly id: string;
    readonly cat: string;
    readonly came: number;
    readonly cityTotal: number;
    readonly mentions7d: number;
  }[],
): EchoCategoryBand {
  const sameCat = target.cat ? matureReports.filter((r) => r.cat === target.cat) : [];
  const pool = sameCat.length >= 3 ? sameCat : matureReports;
  const label = sameCat.length >= 3 ? target.cat : "";
  if (pool.length < 3) {
    return { label, peersCount: pool.length, ready: false };
  }
  return {
    label,
    peersCount: pool.length,
    ready: true,
    came: statOf(pool.map((p) => p.came)),
    city: statOf(pool.map((p) => p.cityTotal)),
    mentions7d: statOf(pool.map((p) => p.mentions7d)),
  };
}

interface EchoHeadlineParts {
  readonly started: boolean;
  readonly registered: number;
  readonly came: number;
  readonly ratePct: number | null;
  readonly liveQuestions: number;
  readonly tapeTakes: number;
  readonly archiveMaterials: number;
  readonly gardenEssays: number;
  readonly mentions: number;
  readonly authors: number;
  readonly peakDay: number | null;
  readonly ownMentions: number;
}

export function headlinePartsOf(
  started: boolean,
  turnout: EchoTurnout,
  city: EchoCityRipples,
  outward: EchoOutwardSummary,
): EchoHeadlineParts {
  return {
    started,
    registered: turnout.registered,
    came: turnout.came,
    ratePct: turnout.rate !== null ? Math.round(turnout.rate * 100) : null,
    liveQuestions: city.live.questions,
    tapeTakes: city.tape.takes,
    archiveMaterials: city.archive.materials,
    gardenEssays: city.garden.essays.length,
    mentions: outward.mentions,
    authors: outward.authors,
    peakDay: outward.peakDay,
    ownMentions: outward.ownMentions,
  };
}

export function headlineOf(started: boolean, turnout: EchoTurnout, city: EchoCityRipples, outward: EchoOutwardSummary): string {
  const p = headlinePartsOf(started, turnout, city, outward);
  if (!p.started) {
    return `活动尚未开始：当前已报名 ${p.registered} 人${p.mentions > 0 ? `，已有 ${p.mentions} 条预热提及` : ""}。`;
  }
  const parts: string[] = [];
  if (p.came > 0) {
    const rateStr = p.ratePct !== null ? `（签到率 ${p.ratePct}%）` : "";
    parts.push(`到场 ${p.came} 人${rateStr}`);
  } else if (p.registered > 0) {
    parts.push(`报名 ${p.registered} 人`);
  } else {
    parts.push("暂无签到记录");
  }

  const cityBits: string[] = [];
  if (p.liveQuestions > 0) cityBits.push(`${p.liveQuestions} 条现场提问`);
  if (p.tapeTakes > 0) cityBits.push(`${p.tapeTakes} 段录音`);
  if (p.archiveMaterials > 0) cityBits.push(`${p.archiveMaterials} 件档案`);
  if (p.gardenEssays > 0) cityBits.push(`${p.gardenEssays} 篇花园长文`);
  if (cityBits.length > 0) {
    parts.push(`城内留下 ${cityBits.join("、")}`);
  } else {
    parts.push("城内暂无沉淀素材");
  }

  if (p.mentions > 0) {
    const peakStr = p.peakDay !== null ? `（峰值在第 +${p.peakDay} 天）` : "";
    parts.push(`城外确认 ${p.mentions} 条独立提及、${p.authors} 位作者${peakStr}`);
  } else if (p.ownMentions > 0) {
    parts.push(`官方发出 ${p.ownMentions} 条动态`);
  } else {
    parts.push("可随时补充城外相关链接");
  }

  return `${parts.join("；")}。`;
}

export function periodSummaryOf(key: EchoPeriodKey, now: number, reports: readonly EchoEventReport[]): EchoPeriodSummary {
  const windowMs = key === "30d" ? 30 * DAY : key === "90d" ? 90 * DAY : Number.POSITIVE_INFINITY;
  const scoped = reports.filter((r) => r.event.started && (windowMs === Number.POSITIVE_INFINITY || r.event.start >= now - windowMs));
  const eventsCount = scoped.length;
  const selfHostedCount = scoped.filter((r) => r.event.selfHosted).length;
  const totalRegistered = scoped.reduce((s, r) => s + r.turnout.registered, 0);
  const totalCame = scoped.reduce((s, r) => s + r.turnout.came, 0);
  const retainedCount = scoped.filter((r) => r.city.retained).length;
  const externalMentions = scoped.reduce((s, r) => s + r.outward.mentions, 0);
  const pendingTotal = scoped.reduce((s, r) => s + r.outward.unsure, 0);

  const uniqueAuthors = new Set<string>();
  for (const r of scoped) {
    for (const m of r.confirmed) {
      if (m.role !== "own") uniqueAuthors.add(`${m.pf}:${(m.author || m.key).toLowerCase()}`);
    }
  }

  return {
    key,
    eventsCount,
    selfHostedCount,
    selfHostedRate: eventsCount > 0 ? selfHostedCount / eventsCount : null,
    totalRegistered,
    totalCame,
    retainedCount,
    retainedRate: eventsCount > 0 ? retainedCount / eventsCount : null,
    externalMentions,
    externalAuthors: uniqueAuthors.size,
    pendingTotal,
  };
}

function mdLabelWithZone(ms: number, zone: number): string {
  const d = new Date(ms + zone * 60_000);
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${m}.${day}`;
}

export function platformStatsOf(confirmed: readonly EchoMentionView[], externalOnly: boolean): readonly EchoPlatformStat[] {
  const map = new Map<string, { pf: string; count: number; eng: number; views: number; viewsFloor: boolean }>();
  for (const m of confirmed) {
    if (externalOnly && m.role === "own") continue;
    const cur = map.get(m.pf) ?? { pf: m.pf, count: 0, eng: 0, views: 0, viewsFloor: false };
    cur.count += 1;
    cur.eng += m.eng;
    cur.views += m.views ?? 0;
    if (m.floor && (m.views ?? 0) > 0) cur.viewsFloor = true;
    map.set(m.pf, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.eng - a.eng);
}

const STANCE_DEFAULTS: Readonly<Record<EchoStance, { readonly title: string; readonly desc: string }>> = {
  support: { title: "现场共鸣与支持观点", desc: "认同核心议题与现场表达，分享一手体悟与收获。" },
  extend: { title: "延伸阐释与跨圈层复盘", desc: "结合其他社区实践或长文播客做进一步拆解。" },
  critique: { title: "不同立场质疑与批评", desc: "提出反面追问、边界反思或对现实落差的批评。" },
  question: { title: "具体细节求证与实操追问", desc: "围绕具体做法、材料经验或后续协作机制提出追问。" },
};

export function resolveEventStructure(
  confirmed: readonly EchoMentionView[],
  explicitSteps: readonly EchoProcessStep[] | undefined,
  explicitViewpoints: readonly EchoViewpoint[] | undefined,
  draft: DraftBody | undefined,
  start: number,
  zone: number,
): {
  readonly steps: readonly EchoProcessStep[];
  readonly viewpoints: readonly EchoViewpoint[];
  readonly confirmed: readonly EchoMentionView[];
} {
  const steps: EchoProcessStep[] = [...(explicitSteps && explicitSteps.length > 0 ? explicitSteps : (draft?.steps ?? []))];
  if (steps.length === 0 && confirmed.length > 0) {
    const byDate = new Map<string, EchoMentionView[]>();
    for (const m of [...confirmed].sort((a, b) => (a.at ?? start) - (b.at ?? start))) {
      const d = mdLabelWithZone(m.at ?? start, zone);
      const list = byDate.get(d) ?? [];
      list.push(m);
      byDate.set(d, list);
    }
    let idx = 1;
    for (const [date, group] of [...byDate.entries()].slice(0, 8)) {
      const lead = group[0];
      steps.push({
        id: `s${idx}`,
        date,
        title: (lead?.title || lead?.quote || `${date} 讨论节点`).slice(0, 48),
        desc: `${date} 收录 ${group.length} 篇讨论`,
      });
      idx += 1;
    }
  }

  const viewpoints: EchoViewpoint[] = [
    ...(explicitViewpoints && explicitViewpoints.length > 0 ? explicitViewpoints : (draft?.viewpoints ?? [])),
  ];
  if (viewpoints.length === 0 && confirmed.length > 0) {
    const byStance = new Map<EchoStance, EchoMentionView[]>();
    for (const m of confirmed) {
      const st = m.stance ?? inferLocalStance(`${m.title} ${m.quote}`);
      const list = byStance.get(st) ?? [];
      list.push(m);
      byStance.set(st, list);
    }
    let idx = 1;
    for (const st of ["support", "extend", "critique", "question"] as const) {
      const group = byStance.get(st);
      if (!group || group.length === 0) continue;
      const meta = STANCE_DEFAULTS[st];
      viewpoints.push({
        id: `vp${idx}`,
        stance: st,
        title: (group[0]?.title || group[0]?.quote || meta.title).slice(0, 64),
        desc: meta.desc,
      });
      idx += 1;
    }
  }

  const stepIds = new Set(steps.map((s) => s.id));
  const stepByDate = new Map(steps.map((s) => [s.date, s.id]));
  const vpIds = new Set(viewpoints.map((v) => v.id));
  const vpByStance = new Map(viewpoints.map((v) => [v.stance, v.id]));

  const normalizedConfirmed = confirmed.map((m) => {
    const stance = m.stance ?? inferLocalStance(`${m.title} ${m.quote}`);
    const dateStr = mdLabelWithZone(m.at ?? start, zone);
    const step = m.step && stepIds.has(m.step) ? m.step : (stepByDate.get(dateStr) ?? steps[0]?.id);
    const topic = m.topic && vpIds.has(m.topic) ? m.topic : (vpByStance.get(stance) ?? viewpoints[0]?.id);
    return {
      ...m,
      stance,
      ...(step ? { step } : {}),
      ...(topic ? { topic } : {}),
    };
  });

  return { steps, viewpoints, confirmed: normalizedConfirmed };
}

function sentimentForStance(stance: EchoStance) {
  return stance === "support" ? "positive" : stance === "critique" ? "negative" : "neutral";
}

export function creatorWorksAndDualOf(
  confirmed: readonly EchoMentionView[],
  zone: number,
): {
  readonly confirmed: readonly EchoMentionView[];
  readonly ownPosts: readonly EchoMentionView[];
  readonly externalPosts: readonly EchoMentionView[];
  readonly works: readonly EchoCreatorWorkView[];
  readonly dailyDual: readonly EchoCreatorDailyBin[];
  readonly spark: readonly number[];
} {
  const normalized = confirmed.map((m) => (m.post?.credited && m.role !== "own" ? { ...m, role: "own" as const } : m));
  const isWork = (m: EchoMentionView) => m.role === "own" && m.post?.credited !== false;
  const owns = normalized.filter(isWork).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const ownByKey = new Map(owns.map((o) => [o.key, o]));
  for (const article of owns) {
    if (article.pf !== "wx") continue;
    const parsed = parseUrlLocally(article.url);
    if (parsed?.pf === "wx") ownByKey.set(parsed.key, article);
  }

  const resolved = normalized.map<EchoMentionView>((m) => {
    if (m.role === "own") return m;
    const parent = m.replyTo ? ownByKey.get(m.replyTo) : undefined;
    if (parent && (m.human || m.via === "hand")) return m;
    const precedes = (post: EchoMentionView) => post.at === undefined || m.at === undefined || post.at <= m.at;
    if (parent && precedes(parent) && (m.pf === parent.pf || (m.pf !== "x" && parent.pf !== "x"))) return m;
    for (const [url] of `${m.title} ${m.quote}`.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      const cited = parseUrlLocally(url);
      const post = cited && ownByKey.get(cited.key);
      if (post && precedes(post)) return { ...m, replyTo: post.key };
    }
    if (!m.replyTo) return m;
    const { replyTo: _unsupported, ...rest } = m;
    return rest;
  });

  const externalPosts = resolved.filter((m) => m.role !== "own");
  const sortedScores = owns.map((o) => o.eng + Math.round((o.views ?? 0) * 0.02)).sort((a, b) => a - b);
  const midIdx = Math.floor(sortedScores.length / 2);
  const medianOwnScore =
    sortedScores.length === 0
      ? 0
      : sortedScores.length % 2 === 1
        ? (sortedScores[midIdx] ?? 0)
        : ((sortedScores[midIdx - 1] ?? 0) + (sortedScores[midIdx] ?? 0)) / 2;

  const works: EchoCreatorWorkView[] = owns.map((o) => {
    const replies = externalPosts.filter((e) => e.replyTo === o.key);
    const score = o.eng + Math.round((o.views ?? 0) * 0.02);
    const baselineMultiple = owns.length >= 2 && medianOwnScore > 0 && score > 0 ? Math.round((score / medianOwnScore) * 10) / 10 : null;
    return {
      key: o.key,
      pf: o.pf,
      ...(o.at !== undefined ? { at: o.at } : {}),
      title: o.title || o.quote || o.url,
      url: o.url,
      ownEng: o.eng,
      ...(o.views !== undefined ? { ownViews: o.views } : {}),
      deltaEng: o.deltaEng,
      snapCount: o.snapCount,
      ...(o.snaps ? { snaps: o.snaps } : {}),
      baselineMultiple,
      replyCount: replies.length,
      replyEng: replies.reduce((s, r) => s + r.eng, 0),
      sentiment: sentimentSummaryOf(replies),
      liveSummary: liveSummaryOf(replies),
    };
  });

  const byDate = new Map<string, { date: string; ownCount: number; ownTitle?: string; externalCount: number; externalEng: number }>();
  for (const m of [...resolved].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    if (m.at === undefined || (m.role === "own" && !isWork(m))) continue;
    const d = mdLabelWithZone(m.at, zone);
    const cur = byDate.get(d) ?? { date: d, ownCount: 0, externalCount: 0, externalEng: 0 };
    if (m.role === "own") {
      cur.ownCount += 1;
      if (!cur.ownTitle) cur.ownTitle = (m.title || m.quote).slice(0, 32);
    } else {
      cur.externalCount += 1;
      cur.externalEng += m.eng;
    }
    byDate.set(d, cur);
  }
  const dailyDual = [...byDate.values()].slice(-14);
  const spark = dailyDual.length >= 2 ? dailyDual.slice(-8).map((b) => b.externalCount + b.ownCount) : [externalPosts.length];

  return {
    confirmed: resolved,
    ownPosts: owns,
    externalPosts,
    works,
    dailyDual,
    spark,
  };
}
