import type {
  EchoAccountSourceKind,
  EchoAccountSummary,
  EchoContentItem,
  EchoCreatorHandle,
  EchoEventReport,
  EchoLiveSummary,
  EchoLiveViewpoint,
  EchoMentionView,
  EchoProfileKind,
  EchoSentiment,
  EchoSentimentSummary,
  EchoSnapPoint,
  EchoStance,
  EchoTopicSummary,
  EchoViewpoint,
  EchoWatchView,
} from "./model.ts";

const CHECKIN_NOISE_RE =
  /^(?:已收藏(?:慢慢看)?|先马(?:后看)?|马住|码住|打卡|插眼|蹲(?:一个)?|转发(?:存着|备用)?|收藏了?|mark|saved?|following|first|沙发|前排)$/i;
const SAVE_METRIC_KEYS = new Set(["save", "repost", "quote", "star", "coin", "fork"]);

const NEGATIVE_RE =
  /质疑|批评|反对|偏难|门槛高|太高|卡住|锁死|失望|不足|问题|缺陷|不好用|焦虑|担忧|泡沫|悬浮|争议|critique|skeptic|difficult|hard to|confusing|fails|broken|too high|barrier|flaw|problem|complaint/i;
const POSITIVE_RE =
  /赞赏|认可|肯定|支持|清晰|少见|推荐|收获|惊艳|扎实|实用|喜欢|好文|启发|共鸣|值得|顺畅|great|excellent|clear|helpful|impressive|love|solid|insightful|best|valuable|appreciate|useful|good/i;
const NEUTRAL_RE =
  /如何|怎么|请问|是否|建议|探讨|延伸|对比|询问|好奇|清单|如果|若把|how to|question|curious|suggest|explore|compare|extend|what if/i;

export const EMPTY_SENTIMENT: EchoSentimentSummary = {
  positive: 0,
  neutral: 0,
  negative: 0,
  total: 0,
  positivePct: 0,
  neutralPct: 0,
  negativePct: 0,
};

const EMPTY_LIVE_SUMMARY: EchoLiveSummary = {
  totalPosts: 0,
  totalAuthors: 0,
  sentiment: EMPTY_SENTIMENT,
  consensus: null,
  viewpoints: [],
  emergingCount: 0,
  emergingSample: null,
  skippedCount: 0,
  lowSample: true,
};

export function isCheckinNoise(text: string, stance?: EchoStance): boolean {
  if (stance) return false;
  const stripped = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[\w.-]+/g, " ")
    .replace(/[\p{P}\p{S}\s]+/gu, "")
    .trim();
  if (stripped.length === 0) return true;
  return CHECKIN_NOISE_RE.test(stripped);
}

function savesOfMetrics(pairs: readonly (readonly [string, number])[]): number {
  let sum = 0;
  for (const [k, v] of pairs) {
    if (SAVE_METRIC_KEYS.has(k.toLowerCase())) sum += v;
  }
  return sum;
}

export function profileKindOfRoleLabel(roleLabel: string): EchoProfileKind {
  return /person|个人|个体|resident|居民/i.test(roleLabel) ? "person" : "org";
}

function sourceKindOf(pf: string, hasPostReceipt: boolean): EchoAccountSourceKind {
  if (hasPostReceipt) return "post";
  if (pf === "substack" || pf === "web" || pf === "xyz") return "feed";
  return "public";
}

export function inferSentiment(text: string, stance?: EchoStance): EchoSentiment {
  if (stance === "critique") return "negative";
  const clean = text.trim();
  if (clean && NEGATIVE_RE.test(clean)) return "negative";
  if (stance === "question") {
    return clean && POSITIVE_RE.test(clean) && !NEUTRAL_RE.test(clean) ? "positive" : "neutral";
  }
  if (stance === "extend") {
    if (clean && POSITIVE_RE.test(clean) && !NEUTRAL_RE.test(clean)) return "positive";
    return "neutral";
  }
  if (stance === "support") return "positive";
  if (clean && POSITIVE_RE.test(clean)) return "positive";
  if (clean && NEUTRAL_RE.test(clean)) return "neutral";
  return clean ? "positive" : "neutral";
}

export function sentimentOfMention(m: Pick<EchoMentionView, "title" | "quote" | "stance" | "sentiment">): EchoSentiment {
  if (m.sentiment) return m.sentiment;
  return inferSentiment(`${m.title} ${m.quote}`, m.stance);
}

export function sentimentSummaryOf(
  items: readonly Pick<EchoMentionView, "title" | "quote" | "stance" | "sentiment">[],
): EchoSentimentSummary {
  if (items.length === 0) return EMPTY_SENTIMENT;
  let positive = 0;
  let neutral = 0;
  let negative = 0;
  for (const it of items) {
    const s = sentimentOfMention(it);
    if (s === "positive") positive += 1;
    else if (s === "negative") negative += 1;
    else neutral += 1;
  }
  const total = positive + neutral + negative;
  if (total === 0) return EMPTY_SENTIMENT;
  const positivePct = Math.round((positive / total) * 100);
  const negativePct = Math.round((negative / total) * 100);
  const neutralPct = Math.max(0, 100 - positivePct - negativePct);
  return {
    positive,
    neutral,
    negative,
    total,
    positivePct,
    neutralPct,
    negativePct,
  };
}

function authorKeyOf(m: Pick<EchoMentionView, "pf" | "author" | "key">): string {
  const clean = m.author.trim().toLowerCase().replace(/^@/, "");
  return `${m.pf}:${clean || m.key}`;
}

function slotForSentiment(sentiment: EchoSentiment, usedSlots: Set<0 | 1 | 2 | 3>): 0 | 1 | 2 | 3 {
  const preferred: readonly (0 | 1 | 2 | 3)[] =
    sentiment === "positive" ? [3, 2, 0, 1] : sentiment === "negative" ? [1, 2, 0, 3] : [0, 2, 3, 1];
  for (const s of preferred) {
    if (!usedSlots.has(s)) {
      usedSlots.add(s);
      return s;
    }
  }
  return preferred[0] ?? 0;
}

function cleanSnippet(text: string, maxLen: number): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

const DEFAULT_CLUSTER_COPY: Readonly<Record<EchoSentiment, { readonly title: string; readonly thesis: string }>> = {
  positive: {
    title: "Positive endorsement",
    thesis: "Readers highlight concrete takeaways and endorse the core direction.",
  },
  neutral: {
    title: "Follow-up & extensions",
    thesis: "Readers ask practical questions or connect the topic with adjacent ideas.",
  },
  negative: {
    title: "Critiques & friction points",
    thesis: "Readers point out adoption barriers, trade-offs, or areas to simplify.",
  },
};

function sentimentRank(s: EchoSentiment): number {
  return s === "negative" ? 3 : s === "neutral" ? 2 : 1;
}

export function deduplicateVoices(items: readonly EchoMentionView[]): {
  readonly voices: readonly EchoMentionView[];
  readonly skippedCount: number;
} {
  let skippedCount = 0;
  const byAuthor = new Map<string, EchoMentionView>();
  for (const m of items) {
    if (isCheckinNoise(`${m.title} ${m.quote}`, m.stance)) {
      skippedCount += 1;
      continue;
    }
    const ak = authorKeyOf(m);
    const prev = byAuthor.get(ak);
    if (!prev) {
      byAuthor.set(ak, m);
      continue;
    }
    const curRank = sentimentRank(sentimentOfMention(m));
    const prevRank = sentimentRank(sentimentOfMention(prev));
    if (curRank > prevRank || (curRank === prevRank && m.eng > prev.eng)) {
      byAuthor.set(ak, m);
    }
  }
  return { voices: [...byAuthor.values()], skippedCount };
}

export function liveSummaryOf(mentions: readonly EchoMentionView[], explicitViewpoints?: readonly EchoViewpoint[]): EchoLiveSummary {
  const pool = mentions.filter((m) => m.role !== "own");
  const basePool = pool.length > 0 ? pool : mentions;
  if (basePool.length === 0) return EMPTY_LIVE_SUMMARY;

  const { voices: effective, skippedCount } = deduplicateVoices(basePool);
  if (effective.length === 0) {
    return { ...EMPTY_LIVE_SUMMARY, skippedCount };
  }

  const sentiment = sentimentSummaryOf(effective);
  const totalAuthors = effective.length;
  const lowSample = totalAuthors < 4;
  const minAuthorsToCluster = effective.length >= 4 && totalAuthors >= 3 ? 2 : 1;

  interface RawCluster {
    readonly id: string;
    readonly title: string;
    readonly thesis: string;
    readonly sentiment: EchoSentiment;
    readonly items: EchoMentionView[];
  }

  const rawClusters: RawCluster[] = [];
  const emergingItems: EchoMentionView[] = [];

  if (explicitViewpoints && explicitViewpoints.length > 0) {
    const byVp = new Map<string, EchoMentionView[]>();
    for (const vp of explicitViewpoints) byVp.set(vp.id, []);
    const fallbackByStance = new Map<EchoStance, string>();
    for (const vp of explicitViewpoints) {
      if (!fallbackByStance.has(vp.stance)) fallbackByStance.set(vp.stance, vp.id);
    }
    for (const m of effective) {
      const targetVp =
        m.topic && byVp.has(m.topic) ? m.topic : m.stance && fallbackByStance.has(m.stance) ? fallbackByStance.get(m.stance) : undefined;
      if (targetVp) {
        byVp.get(targetVp)?.push(m);
      } else {
        emergingItems.push(m);
      }
    }
    for (const vp of explicitViewpoints) {
      const group = byVp.get(vp.id) ?? [];
      if (group.length === 0) continue;
      const authorsCount = new Set(group.map(authorKeyOf)).size;
      if (authorsCount < minAuthorsToCluster && rawClusters.length >= 1) {
        emergingItems.push(...group);
        continue;
      }
      const groupSent = inferSentiment(`${vp.title} ${vp.desc ?? ""}`, vp.stance);
      rawClusters.push({
        id: vp.id,
        title: cleanSnippet(vp.title, 44),
        thesis: cleanSnippet(vp.desc || DEFAULT_CLUSTER_COPY[groupSent].thesis, 110),
        sentiment: groupSent,
        items: group,
      });
    }
  }

  if (rawClusters.length === 0) {
    const buckets: Record<EchoSentiment, EchoMentionView[]> = {
      positive: [],
      neutral: [],
      negative: [],
    };
    for (const m of effective) {
      buckets[sentimentOfMention(m)].push(m);
    }
    for (const key of ["positive", "neutral", "negative"] as const) {
      const group = buckets[key];
      if (group.length === 0) continue;
      const authorsCount = new Set(group.map(authorKeyOf)).size;
      if (authorsCount < minAuthorsToCluster && rawClusters.length >= 1) {
        emergingItems.push(...group);
        continue;
      }
      const lead = [...group].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];
      const def = DEFAULT_CLUSTER_COPY[key];
      const leadHeading = cleanSnippet(lead?.title || lead?.quote || def.title, 44);
      rawClusters.push({
        id: `live-${key}`,
        title: leadHeading || def.title,
        thesis: def.thesis,
        sentiment: key,
        items: group,
      });
    }
  }

  if (rawClusters.length === 0 && emergingItems.length > 0) {
    const lead = emergingItems[0];
    const leadSent = lead ? sentimentOfMention(lead) : "positive";
    rawClusters.push({
      id: "live-main",
      title: cleanSnippet(lead?.title || lead?.quote || DEFAULT_CLUSTER_COPY[leadSent].title, 44),
      thesis: DEFAULT_CLUSTER_COPY[leadSent].thesis,
      sentiment: leadSent,
      items: [...emergingItems],
    });
    emergingItems.length = 0;
  }

  rawClusters.sort((a, b) => b.items.length - a.items.length);
  const usedSlots = new Set<0 | 1 | 2 | 3>();
  const viewpoints: EchoLiveViewpoint[] = rawClusters.slice(0, 4).map((cl) => {
    const top = [...cl.items].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];
    const authors = new Set(cl.items.map(authorKeyOf)).size;
    const platforms = [...new Set(cl.items.map((x) => x.pf))].slice(0, 3);
    return {
      id: cl.id,
      slot: slotForSentiment(cl.sentiment, usedSlots),
      title: cl.title,
      thesis: cl.thesis,
      sentiment: cl.sentiment,
      count: cl.items.length,
      authors,
      sharePct: Math.round((cl.items.length / effective.length) * 100),
      quote: cleanSnippet(top?.quote || top?.title || "", 140),
      quoteAuthor: top?.author ? `@${top.author.replace(/^@/, "")}` : (top?.pf ?? ""),
      platforms,
    };
  });

  for (const extra of rawClusters.slice(4)) {
    emergingItems.push(...extra.items);
  }

  let consensus: string | null = null;
  if (viewpoints.length >= 2) {
    const posVp = viewpoints.find((v) => v.sentiment === "positive") ?? viewpoints[0];
    const otherVp = viewpoints.find((v) => v.id !== posVp?.id);
    if (posVp && otherVp) {
      consensus = `${posVp.title} (${posVp.sharePct}%) · ${otherVp.title} (${otherVp.sharePct}%)`;
    }
  } else if (viewpoints.length === 1 && (viewpoints[0]?.authors ?? 0) >= 2) {
    const only = viewpoints[0];
    if (only) consensus = only.quote || only.title;
  }

  const emergingLead = [...emergingItems].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0))[0];

  return {
    totalPosts: effective.length,
    totalAuthors,
    sentiment,
    consensus,
    viewpoints,
    emergingCount: emergingItems.length,
    emergingSample: emergingLead ? cleanSnippet(emergingLead.quote || emergingLead.title, 100) : null,
    skippedCount,
    lowSample,
  };
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function roundMultiple(value: number, baseline: number): number | null {
  if (baseline <= 0 || value <= 0) return null;
  return Math.round((value / baseline) * 10) / 10;
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

function inferHandleFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const segs = u.pathname.split("/").filter(Boolean);
    if ((host === "x.com" || host === "twitter.com") && segs[0] && segs[1] === "status") {
      return segs[0];
    }
    if (host === "bsky.app" && segs[0] === "profile" && segs[1]) {
      return segs[1];
    }
    if (host === "github.com" && segs[0]) {
      return segs[0];
    }
    if (segs[0]?.startsWith("@") && segs[0].length > 1) {
      return segs[0].slice(1);
    }
  } catch {}
  return "";
}

function topicKeyAndLabelOf(
  post: EchoMentionView,
  watchTitle: string,
  watchCat: string,
  watchTerms: readonly string[],
): { readonly key: string; readonly label: string } {
  const hay = `${post.title} ${post.quote}`.toLowerCase();
  for (const term of watchTerms) {
    const clean = term.trim();
    if (clean.length >= 2 && hay.includes(clean.toLowerCase())) {
      return { key: `topic:${clean.toLowerCase()}`, label: clean };
    }
  }
  if (watchCat.trim()) {
    const c = watchCat.trim();
    return { key: `topic:${c.toLowerCase()}`, label: c };
  }
  const heading = (post.title || watchTitle).split(/[：:|｜—–-]/)[0]?.trim() || watchTitle || post.pf;
  const label = cleanSnippet(heading, 28);
  return { key: `topic:${label.toLowerCase()}`, label };
}

export function deriveEchoFollowup(
  watchReports: ReadonlyMap<string, EchoWatchView>,
  eventReports: ReadonlyMap<string, EchoEventReport>,
): {
  readonly accounts: readonly EchoAccountSummary[];
  readonly contents: readonly EchoContentItem[];
  readonly topics: readonly EchoTopicSummary[];
  readonly sentiment: EchoSentimentSummary;
} {
  interface AccountBucket {
    readonly key: string;
    readonly pf: string;
    readonly handle: string;
    url?: string;
    ownerTitle: string;
    watchId?: string;
    profileKind: EchoProfileKind;
    hasPostReceipt: boolean;
    posts: EchoMentionView[];
    replies: EchoMentionView[];
  }

  const accountMap = new Map<string, AccountBucket>();
  const ensureAccount = (
    pf: string,
    handleRaw: string,
    ownerTitle: string,
    watchId?: string,
    url?: string,
    profileKind: EchoProfileKind = "org",
  ): AccountBucket | undefined => {
    const cleanPf = pf.trim().toLowerCase();
    const norm = normalizeHandle(handleRaw);
    if (!cleanPf || !norm) return undefined;
    const key = `${cleanPf}:${norm}`;
    let cur = accountMap.get(key);
    if (!cur) {
      cur = {
        key,
        pf: cleanPf,
        handle: handleRaw.trim().replace(/^@/, ""),
        ...(url ? { url } : {}),
        ownerTitle,
        ...(watchId ? { watchId } : {}),
        profileKind,
        hasPostReceipt: false,
        posts: [],
        replies: [],
      };
      accountMap.set(key, cur);
    } else {
      if (!cur.url && url) cur.url = url;
      if (!cur.watchId && watchId) cur.watchId = watchId;
    }
    return cur;
  };

  for (const w of watchReports.values()) {
    if (w.kind === "creator") {
      const pKind = profileKindOfRoleLabel(w.roleLabel);
      for (const h of w.handles) {
        ensureAccount(h.pf, h.handle, w.title, w.id, h.url, pKind);
      }
    } else {
      for (const acc of w.accounts) {
        ensureAccount("x", acc, w.title, w.id, undefined, "org");
      }
    }
  }

  interface RawContentEntry {
    readonly watchId: string;
    readonly ownerTitle: string;
    readonly accountHandle: string;
    readonly accountKey: string;
    readonly cat: string;
    readonly terms: readonly string[];
    readonly explicitViewpoints: readonly EchoViewpoint[];
    readonly post: EchoMentionView;
    readonly replies: EchoMentionView[];
  }

  const seenContentUrls = new Set<string>();
  const rawContents: RawContentEntry[] = [];
  const allExternalMentions: EchoMentionView[] = [];
  const seenExternalUrls = new Set<string>();

  for (const w of watchReports.values()) {
    const ownPosts = w.confirmed.filter((m) => m.role === "own");
    const extPosts = w.confirmed.filter((m) => m.role !== "own");
    const cat = w.kind === "event" ? w.cat : "";
    const explicitVps = w.kind === "event" ? w.viewpoints : [];

    for (const ext of extPosts) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }

    for (const own of ownPosts) {
      if (seenContentUrls.has(own.url)) continue;
      const urlHandle = inferHandleFromUrl(own.url);
      const authorHandle = own.author.trim().replace(/^@/, "");
      const matchedBound =
        w.kind === "creator"
          ? w.handles.find(
              (h) =>
                h.pf.toLowerCase() === own.pf.toLowerCase() &&
                (normalizeHandle(h.handle) === normalizeHandle(urlHandle ?? "") ||
                  normalizeHandle(h.handle) === normalizeHandle(authorHandle)),
            )?.handle
          : undefined;
      if (w.kind === "creator" && own.post?.credited && !matchedBound) continue;
      seenContentUrls.add(own.url);
      const handleLabel =
        matchedBound ||
        (urlHandle && urlHandle.toLowerCase() !== "i" ? urlHandle : "") ||
        authorHandle ||
        (w.kind === "creator" ? (w.handles.find((h) => h.pf === own.pf)?.handle ?? w.title) : w.title);
      const linkedReplies = extPosts.filter(
        (e) => e.replyTo === own.key || (own.url && `${e.title} ${e.quote} ${e.url}`.includes(own.url)),
      );
      const effectiveReplies = linkedReplies.length > 0 ? linkedReplies : ownPosts.length === 1 ? extPosts : [];
      const pKind = w.kind === "creator" ? profileKindOfRoleLabel(w.roleLabel) : "org";
      const bucket = ensureAccount(own.pf, handleLabel, w.title, w.id, undefined, pKind);
      if (bucket) {
        if (own.via === "post") bucket.hasPostReceipt = true;
        bucket.posts.push(own);
        for (const r of effectiveReplies) bucket.replies.push(r);
      }
      const resolvedHandle = bucket?.handle ?? handleLabel.trim().replace(/^@/, "");
      const resolvedAccKey = bucket?.key ?? `${own.pf.toLowerCase()}:${normalizeHandle(resolvedHandle)}`;
      rawContents.push({
        watchId: w.id,
        ownerTitle: w.title,
        accountHandle: resolvedHandle,
        accountKey: resolvedAccKey,
        cat,
        terms: w.terms,
        explicitViewpoints: explicitVps,
        post: own,
        replies: effectiveReplies,
      });
    }
  }

  for (const rep of eventReports.values()) {
    if (watchReports.has(rep.event.id)) continue;
    for (const ext of rep.confirmed.filter((m) => m.role !== "own")) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }
  }

  const accountBaselineMap = new Map<string, number>();
  const accounts: EchoAccountSummary[] = [];
  for (const b of accountMap.values()) {
    const postScores = b.posts.map((p) => p.eng + Math.round((p.views ?? 0) * 0.02));
    const med = medianOf(postScores);
    accountBaselineMap.set(b.key, med);

    const metricTotals = new Map<string, number>();
    let views = 0;
    let viewsFloor = false;
    let saves = 0;
    let eng = 0;
    let latestAt: number | undefined;
    for (const p of b.posts) {
      views += p.views ?? 0;
      if (p.floor && (p.views ?? 0) > 0) viewsFloor = true;
      saves += savesOfMetrics(p.n);
      eng += p.eng;
      if (p.at !== undefined && (latestAt === undefined || p.at > latestAt)) latestAt = p.at;
      for (const [mk, mv] of p.n) {
        metricTotals.set(mk, (metricTotals.get(mk) ?? 0) + mv);
      }
    }
    const topPostScore = postScores.length > 0 ? Math.max(...postScores) : 0;
    const baselineMultiple = b.posts.length >= 2 ? roundMultiple(topPostScore, med) : null;
    const dedupReplies = [...new Map(b.replies.map((r) => [r.key, r])).values()];
    const { voices: voicedAccountReplies } = deduplicateVoices(dedupReplies);
    const topMetrics = [...metricTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);

    accounts.push({
      key: b.key,
      pf: b.pf,
      handle: b.handle,
      ...(b.url ? { url: b.url } : {}),
      ownerTitle: b.ownerTitle,
      ...(b.watchId ? { watchId: b.watchId } : {}),
      profileKind: b.profileKind,
      sourceKind: sourceKindOf(b.pf, b.hasPostReceipt),
      postCount: b.posts.length,
      views,
      viewsFloor,
      saves,
      eng,
      topMetrics,
      replyCount: voicedAccountReplies.length,
      ...(latestAt !== undefined ? { latestAt } : {}),
      baselineMultiple,
      sentiment: sentimentSummaryOf(voicedAccountReplies),
    });
  }
  accounts.sort((a, b) => b.eng - a.eng || b.views - a.views || b.postCount - a.postCount || a.key.localeCompare(b.key));

  const contents: EchoContentItem[] = rawContents.map((entry) => {
    const { post, replies, watchId, ownerTitle, accountHandle, accountKey, cat, terms, explicitViewpoints } = entry;
    const accMed = accountBaselineMap.get(accountKey) ?? 0;
    const score = post.eng + Math.round((post.views ?? 0) * 0.02);
    const baselineMultiple = roundMultiple(score, accMed);
    const { key: topicKey, label: topicLabel } = topicKeyAndLabelOf(post, ownerTitle, cat, terms);
    const snaps: readonly EchoSnapPoint[] =
      post.snaps && post.snaps.length > 0
        ? post.snaps
        : post.at !== undefined
          ? [{ at: post.at, eng: post.eng, ...(post.views !== undefined ? { views: post.views } : {}) }]
          : [];
    const liveSummary = liveSummaryOf(replies, explicitViewpoints);
    const sentiment = liveSummary.sentiment;
    const saves = savesOfMetrics(post.n);
    const topVp = liveSummary.viewpoints.find((v) => v.sentiment === "negative") ?? liveSummary.viewpoints[0];

    return {
      key: post.key,
      watchId,
      ownerTitle,
      accountKey,
      pf: post.pf,
      account: accountHandle,
      title: post.title || post.quote || post.url,
      url: post.url,
      ...(post.at !== undefined ? { at: post.at } : {}),
      topicKey,
      topicLabel,
      views: post.views ?? 0,
      viewsFloor: post.floor,
      saves,
      eng: post.eng,
      deltaEng: post.deltaEng,
      snapCount: Math.max(post.snapCount, snaps.length),
      snaps,
      baselineMultiple,
      replyCount: replies.length,
      replyEng: replies.reduce((s, r) => s + r.eng, 0),
      replyAuthors: liveSummary.totalAuthors,
      skippedCount: liveSummary.skippedCount ?? 0,
      lowSample: Boolean(liveSummary.lowSample),
      ...(topVp ? { focusLabel: topVp.title } : {}),
      sentiment,
      liveSummary,
      replies,
    };
  });
  contents.sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng);

  interface TopicAcc {
    readonly key: string;
    label: string;
    contentKeys: string[];
    ownViews: number;
    ownEng: number;
    multiples: number[];
    mentionsMap: Map<string, EchoMentionView>;
    explicitViewpoints: EchoViewpoint[];
  }

  const topicMap = new Map<string, TopicAcc>();
  const ensureTopic = (key: string, label: string): TopicAcc => {
    let cur = topicMap.get(key);
    if (!cur) {
      cur = {
        key,
        label,
        contentKeys: [],
        ownViews: 0,
        ownEng: 0,
        multiples: [],
        mentionsMap: new Map(),
        explicitViewpoints: [],
      };
      topicMap.set(key, cur);
    }
    return cur;
  };

  for (const c of contents) {
    const t = ensureTopic(c.topicKey, c.topicLabel);
    t.contentKeys.push(c.key);
    t.ownViews += c.views;
    t.ownEng += c.eng;
    if (c.baselineMultiple !== null) t.multiples.push(c.baselineMultiple);
    for (const r of c.replies) t.mentionsMap.set(r.key, r);
  }

  for (const w of watchReports.values()) {
    const extOnly = w.confirmed.filter((m) => m.role !== "own");
    if (extOnly.length === 0) continue;
    const label = w.kind === "event" && w.cat ? w.cat : cleanSnippet(w.title, 28);
    const key = `topic:${label.toLowerCase()}`;
    const matchedExisting = [...topicMap.values()].find((tp) => extOnly.some((m) => tp.mentionsMap.has(m.key)));
    const bucket = matchedExisting ?? ensureTopic(key, label);
    for (const m of extOnly) bucket.mentionsMap.set(m.key, m);
    if (w.kind === "event" && w.viewpoints.length > 0 && bucket.explicitViewpoints.length === 0) {
      bucket.explicitViewpoints.push(...w.viewpoints);
    }
  }

  const topics: EchoTopicSummary[] = [...topicMap.values()]
    .map((tp) => {
      const mentions = [...tp.mentionsMap.values()].sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0));
      const extEng = mentions.reduce((s, m) => s + m.eng, 0);
      const extViews = mentions.reduce((s, m) => s + (m.views ?? 0), 0);
      const avgMult =
        tp.multiples.length > 0 ? Math.round((tp.multiples.reduce((s, v) => s + v, 0) / tp.multiples.length) * 10) / 10 : null;
      return {
        key: tp.key,
        title: tp.label,
        ownPostCount: tp.contentKeys.length,
        externalCount: mentions.length,
        views: tp.ownViews + extViews,
        eng: tp.ownEng + extEng,
        baselineMultiple: avgMult,
        sentiment: sentimentSummaryOf(mentions),
        liveSummary: liveSummaryOf(mentions, tp.explicitViewpoints),
        contentKeys: tp.contentKeys,
        mentions,
      };
    })
    .sort((a, b) => b.externalCount + b.ownPostCount - (a.externalCount + a.ownPostCount) || b.eng - a.eng);

  const { voices: allExternalVoices } = deduplicateVoices(allExternalMentions);

  return {
    accounts,
    contents,
    topics,
    sentiment: sentimentSummaryOf(allExternalVoices),
  };
}

export function discoverUntrackedPostAccounts(
  receipts: readonly { readonly platform: string; readonly url: string; readonly handle?: string }[],
  trackedAccounts: readonly EchoAccountSummary[],
): EchoCreatorHandle[] {
  const trackedKeys = new Set(trackedAccounts.map((a) => a.key));
  const seen = new Set<string>();
  const out: EchoCreatorHandle[] = [];
  for (const r of receipts) {
    const pf = r.platform.trim().toLowerCase();
    const handle = (r.handle?.trim().replace(/^@/, "") || inferHandleFromUrl(r.url)).trim();
    if (!pf || !handle) continue;
    const key = `${pf}:${normalizeHandle(handle)}`;
    if (trackedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ pf, handle, ...(r.url ? { url: r.url } : {}) });
  }
  return out;
}
