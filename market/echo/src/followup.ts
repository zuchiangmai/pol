import { identityKeyOf, normalizePlatformId, UNLINKED_ACCOUNT_TARGET } from "./identity.ts";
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

const NEGATIVE_RE =
  /质疑|批评|反对|偏难|门槛高|太高|卡住|锁死|失望|不足|缺陷|不(?:好用|推荐|喜欢|支持|满意|认同|值得|认可|实用)|担忧|争议|\b(?:critique|skeptical|difficult|hard to|confusing|fails|broken|too high|barriers?|flaws?|complaints?|terrible|awful|disappointing|thanks for nothing)\b/i;
const NEGATED_PRAISE_RE =
  /\b(?:not|never|don['’]t|doesn['’]t|didn['’]t) (?:(?:a|an|the|very|that|really|so) ){0,2}(?:good|great|best|helpful|useful|recommend(?:ed)?|appreciate|like|love|support|clear|excellent)\b/i;
const POSITIVE_RE =
  /赞赏|认可|肯定|支持|清晰|少见|推荐|收获|惊艳|扎实|实用|喜欢|好文|启发|共鸣|值得|顺畅|感谢|\b(?:great|excellent|clear|helpful|impressive|loved?|solid|insightful|best|valuable|appreciate|useful|good)\b/i;
const THANKS_RE =
  /\b(?:thanks|thank you)\s+(?:to\s+)?(?:(?:our\s+host\s+)?@(\w+)(?=,?\s+for\b)|our\s+host\s+@(\w+)|for\s+(?:hosting|helping|sharing|organizing|supporting)\b)/i;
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
  const plain = text.replace(/https?:\/\/\S+/gi, " ");
  const words = plain.replace(/@[\w.-]+/g, " ");
  const stripped = words.replace(/[\p{P}\p{S}\s]+/gu, "");
  if (stripped.length === 0) return true;
  if (
    (plain.match(/@[\w.-]+/g)?.length ?? 0) >= 3 &&
    /^\w{1,16}$/.test(stripped) &&
    (words.match(/\w+/g)?.length ?? 0) <= 1 &&
    !POSITIVE_RE.test(words) &&
    !NEGATIVE_RE.test(words) &&
    !THANKS_RE.test(plain)
  )
    return true;
  return CHECKIN_NOISE_RE.test(stripped);
}

function reportedCounts(metrics: ReadonlyMap<string, number>) {
  const saves = metrics.get("save");
  const likes = metrics.get("like");
  const platformReplies = metrics.get("reply");
  return {
    ...(saves !== undefined ? { saves } : {}),
    ...(likes !== undefined ? { likes } : {}),
    ...(platformReplies !== undefined ? { platformReplies } : {}),
  };
}

function profileKindOfRoleLabel(roleLabel: string): EchoProfileKind {
  return /person|个人|个体|resident|居民/i.test(roleLabel) ? "person" : "org";
}

function sourceKindOf(pf: string, hasPostReceipt: boolean): EchoAccountSourceKind {
  if (hasPostReceipt) return "post";
  if (pf === "substack" || pf === "web" || pf === "xyz") return "feed";
  return "public";
}

export function inferSentiment(text: string, stance?: EchoStance, accounts?: ReadonlySet<string>): EchoSentiment {
  if (stance === "critique") return "negative";
  const plain = text.replace(/https?:\/\/\S+/gi, " ");
  const clean = plain
    .replace(/@[\w.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (NEGATIVE_RE.test(clean) || NEGATED_PRAISE_RE.test(clean)) return "negative";
  if (/\b(?:no thanks|thanks in advance|thanks\s*,?\s*(?:but|anyway))\b/i.test(clean)) return "neutral";
  const thanks = THANKS_RE.exec(plain);
  const recipient = (thanks?.[1] ?? thanks?.[2])?.toLowerCase();
  if (thanks && (!recipient || !accounts?.size || accounts.has(recipient))) return "positive";
  if (stance === "support") return "positive";
  if (stance === "question" || NEUTRAL_RE.test(clean)) return "neutral";
  const venueMention = accounts?.size && Array.from(plain.matchAll(/\bat\s+@(\w+)/gi)).some((m) => accounts.has(m[1]?.toLowerCase() ?? ""));
  const evaluation = venueMention
    ? clean.replace(
        /\b(?:great|excellent|good|impressive|best|valuable|insightful)\s+(?:event|meetup|talk|session|workshop|conference|presentation|panel|warm[ -]?up|concert|hackathon)s?\b/gi,
        " ",
      )
    : clean;
  return POSITIVE_RE.test(evaluation) ? "positive" : "neutral";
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
  return s === "negative" ? 3 : s === "positive" ? 2 : 1;
}

export function deduplicateVoices(items: readonly EchoMentionView[]): {
  readonly voices: readonly EchoMentionView[];
  readonly skippedCount: number;
} {
  let skippedCount = 0;
  const byAuthor = new Map<string, EchoMentionView>();
  for (const m of items) {
    if (isCheckinNoise(`${m.title} ${m.quote}`, m.via === "search" && !m.human ? undefined : m.stance)) {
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
  const basePool = mentions.filter((m) => m.role !== "own");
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

function tagsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_]{2,48})(?![\p{L}\p{N}_])/gu)].flatMap((m) => m[1] ?? []);
}

function recurringTags(posts: readonly EchoMentionView[]): Map<string, string> {
  const once = new Set<string>();
  const repeated = new Map<string, string>();
  for (const post of posts) {
    const tags = tagsIn(`${post.title} ${post.quote}`);
    for (const tag of tags) {
      const key = tag.toLowerCase();
      if (tag.length >= 4 && once.has(key)) repeated.set(key, tag);
    }
    for (const tag of tags) once.add(tag.toLowerCase());
  }
  return repeated;
}

function topicKeyAndLabelOf(
  post: EchoMentionView,
  tags: ReadonlyMap<string, string>,
  watchCat: string,
  watchTerms: readonly string[],
  selfNames: ReadonlySet<string>,
): { readonly key: string; readonly label: string } {
  const hay = `${post.title} ${post.quote}`.toLowerCase();
  for (const term of watchTerms) {
    const clean = term.trim();
    const low = clean.toLowerCase();
    if (clean.length >= 2 && !selfNames.has(low) && hay.includes(low)) {
      return { key: `topic:${low}`, label: clean };
    }
  }
  if (watchCat.trim() && !selfNames.has(watchCat.trim().toLowerCase())) {
    const c = watchCat.trim();
    return { key: `topic:${c.toLowerCase()}`, label: c };
  }
  for (const tag of tagsIn(`${post.title} ${post.quote}`)) {
    if (!selfNames.has(tag.toLowerCase())) return { key: `topic:${tag.toLowerCase()}`, label: tag };
  }
  for (const token of hay.replace(/https?:\/\/\S+|@[\w.-]+/gi, " ").split(/[^\p{L}\p{N}_]+/u)) {
    const tag = tags.get(token);
    if (tag && !selfNames.has(token)) return { key: `topic:${token}`, label: tag };
  }
  const rawHeading = (post.title || post.quote).split(/[：:|｜—–\-.\n]/)[0]?.trim() ?? "";
  const heading = rawHeading && !selfNames.has(rawHeading.toLowerCase()) ? rawHeading : post.pf.toUpperCase();
  const label = cleanSnippet(heading, 28);
  return { key: `topic:${label.toLowerCase()}`, label };
}

export function deriveEchoFollowup(
  watchReports: ReadonlyMap<string, EchoWatchView>,
  eventReports: ReadonlyMap<string, EchoEventReport>,
  unassignedAccounts: readonly EchoCreatorHandle[] = [],
  unlinkedMentions: readonly EchoMentionView[] = [],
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
    entityIds: string[];
    entityTitles: string[];
    oauthId?: string;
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
    postSource = false,
    oauthId?: string,
  ): AccountBucket | undefined => {
    const cleanPf = normalizePlatformId(pf);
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
        entityIds: watchId ? [watchId] : [],
        entityTitles: watchId && ownerTitle ? [ownerTitle] : [],
        ...(oauthId ? { oauthId } : {}),
        profileKind,
        hasPostReceipt: postSource,
        posts: [],
        replies: [],
      };
      accountMap.set(key, cur);
    } else {
      if (!cur.url && url) cur.url = url;
      if (!cur.oauthId && oauthId) cur.oauthId = oauthId;
      if (postSource) cur.hasPostReceipt = true;
      if (watchId && !cur.entityIds.includes(watchId)) {
        cur.entityIds.push(watchId);
        if (ownerTitle && !cur.entityTitles.includes(ownerTitle)) cur.entityTitles.push(ownerTitle);
      }
    }
    return cur;
  };

  for (const w of watchReports.values()) {
    if (w.kind === "creator") {
      const pKind = profileKindOfRoleLabel(w.roleLabel);
      for (const h of w.handles) {
        ensureAccount(h.pf, h.handle, w.title, w.id, h.url, pKind, h.sourceKind === "post", h.sourceKind === "post" ? h.id : undefined);
      }
    } else {
      for (const acc of w.accounts) {
        ensureAccount("x", acc, w.title, w.id, undefined, "org");
      }
    }
  }
  for (const loose of unassignedAccounts) {
    ensureAccount(
      loose.pf,
      loose.handle,
      "",
      undefined,
      loose.url,
      "org",
      loose.sourceKind === "post",
      loose.sourceKind === "post" ? loose.id : undefined,
    );
  }

  interface RawContentEntry {
    readonly watchId: string;
    readonly entityIds: readonly string[];
    readonly ownerTitle: string;
    readonly accountHandle: string;
    readonly accountKey: string;
    readonly cat: string;
    readonly terms: readonly string[];
    readonly tags: ReadonlyMap<string, string>;
    readonly selfNames: ReadonlySet<string>;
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
    const tags = recurringTags(ownPosts);
    const selfHandles = new Set<string>(
      w.kind === "creator"
        ? w.handles.map((h) => normalizeHandle(h.handle)).filter(Boolean)
        : w.accounts.map((a) => normalizeHandle(a)).filter(Boolean),
    );
    const bound = w.kind === "creator" ? w.handles : [];
    const selfNames = new Set<string>([w.title.trim().toLowerCase(), ...selfHandles]);
    const extPosts = w.confirmed.filter(
      (m) =>
        m.role !== "own" &&
        !(w.kind === "creator"
          ? bound.some((h) => identityKeyOf(h.pf, h.handle) === identityKeyOf(m.pf, m.author))
          : selfHandles.has(normalizeHandle(m.author))),
    );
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
      const urlHandle = own.pf === "ins" ? "" : inferHandleFromUrl(own.url);
      const authorHandle = (own.coauthor || own.author).trim().replace(/^@/, "");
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
      const samePlatform = bound.filter((h) => h.pf === own.pf);
      const handleLabel =
        matchedBound ||
        (urlHandle && urlHandle.toLowerCase() !== "i" ? urlHandle : "") ||
        authorHandle ||
        (w.kind === "creator" ? (samePlatform.length === 1 ? (samePlatform[0]?.handle ?? "") : "") : w.title);
      const linkedReplies = extPosts.filter(
        (e) => e.replyTo === own.key || (w.kind === "event" && Boolean(own.url && `${e.title} ${e.quote} ${e.url}`.includes(own.url))),
      );
      const effectiveReplies = linkedReplies;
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
        watchId: bucket?.entityIds[0] ?? w.id,
        entityIds: bucket ? [...bucket.entityIds] : [w.id],
        ownerTitle: bucket?.entityTitles.length ? bucket.entityTitles.join(" · ") : w.title,
        accountHandle: resolvedHandle,
        accountKey: resolvedAccKey,
        cat,
        terms: w.terms,
        tags,
        selfNames,
        explicitViewpoints: explicitVps,
        post: own,
        replies: effectiveReplies,
      });
    }
  }

  if (unlinkedMentions.length > 0) {
    const confirmedUnlinked = unlinkedMentions.filter((m) => m.verdict === "y");
    const ownUnlinked = confirmedUnlinked.filter((m) => m.role === "own");
    const extUnlinked = confirmedUnlinked.filter((m) => m.role !== "own");
    const tags = recurringTags(ownUnlinked);
    for (const ext of extUnlinked) {
      if (!seenExternalUrls.has(ext.url)) {
        seenExternalUrls.add(ext.url);
        allExternalMentions.push(ext);
      }
    }
    for (const own of ownUnlinked) {
      if (seenContentUrls.has(own.url)) continue;
      const urlHandle = own.pf === "ins" ? "" : inferHandleFromUrl(own.url);
      const authorHandle = (own.coauthor || own.author).trim().replace(/^@/, "");
      const handleLabel = (urlHandle && urlHandle.toLowerCase() !== "i" ? urlHandle : "") || authorHandle;
      if (!handleLabel) continue;
      const key = `${normalizePlatformId(own.pf)}:${normalizeHandle(handleLabel)}`;
      const bucket = accountMap.get(key);
      if (!bucket) continue;
      seenContentUrls.add(own.url);
      const effectiveReplies = extUnlinked.filter((e) => e.replyTo === own.key);
      if (own.via === "post") bucket.hasPostReceipt = true;
      bucket.posts.push(own);
      for (const r of effectiveReplies) bucket.replies.push(r);
      rawContents.push({
        watchId: bucket.entityIds[0] ?? UNLINKED_ACCOUNT_TARGET,
        entityIds: [...bucket.entityIds],
        ownerTitle: bucket.entityTitles.join(" · "),
        accountHandle: bucket.handle,
        accountKey: bucket.key,
        cat: "",
        terms: [],
        tags,
        selfNames: new Set([normalizeHandle(bucket.handle)]),
        explicitViewpoints: [],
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
    let views: number | undefined;
    let viewsFloor = false;
    let eng = 0;
    let latestAt: number | undefined;
    for (const p of b.posts) {
      if (p.views !== undefined) views = (views ?? 0) + p.views;
      if (p.floor && (p.views ?? 0) > 0) viewsFloor = true;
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
      ownerTitle: b.entityTitles.join(" · "),
      ...(b.entityIds[0] ? { watchId: b.entityIds[0] } : {}),
      entityIds: [...b.entityIds],
      entityTitles: [...b.entityTitles],
      ...(b.oauthId ? { oauthId: b.oauthId } : {}),
      removable: !b.hasPostReceipt,
      profileKind: b.profileKind,
      sourceKind: sourceKindOf(b.pf, b.hasPostReceipt),
      postCount: b.posts.length,
      ...(views !== undefined ? { views } : {}),
      viewsFloor,
      ...reportedCounts(metricTotals),
      eng,
      topMetrics,
      replyCount: voicedAccountReplies.length,
      ...(latestAt !== undefined ? { latestAt } : {}),
      baselineMultiple,
      sentiment: sentimentSummaryOf(voicedAccountReplies),
    });
  }
  accounts.sort((a, b) => b.eng - a.eng || (b.views ?? -1) - (a.views ?? -1) || b.postCount - a.postCount || a.key.localeCompare(b.key));

  const contents: EchoContentItem[] = rawContents.map((entry) => {
    const { post, replies, watchId, entityIds, ownerTitle, accountHandle, accountKey, cat, terms, selfNames, explicitViewpoints } = entry;
    const accMed = accountBaselineMap.get(accountKey) ?? 0;
    const score = post.eng + Math.round((post.views ?? 0) * 0.02);
    const baselineMultiple = roundMultiple(score, accMed);
    const { key: topicKey, label: topicLabel } = topicKeyAndLabelOf(post, entry.tags, cat, terms, selfNames);
    const snaps: readonly EchoSnapPoint[] =
      post.snaps && post.snaps.length > 0
        ? post.snaps
        : post.at !== undefined
          ? [{ at: post.at, eng: post.eng, ...(post.views !== undefined ? { views: post.views, viewAt: null } : {}) }]
          : [];
    const liveSummary = liveSummaryOf(replies, explicitViewpoints);
    const sentiment = liveSummary.sentiment;
    const topVp = liveSummary.viewpoints.find((v) => v.sentiment === "negative") ?? liveSummary.viewpoints[0];

    return {
      key: post.key,
      watchId,
      entityIds,
      ownerTitle,
      ...(accountHandle ? { accountKey } : {}),
      pf: post.pf,
      account: accountHandle,
      ...(post.coauthor ? { originalAuthor: post.author } : {}),
      title: post.title || post.quote || post.url,
      url: post.url,
      ...(post.at !== undefined ? { at: post.at } : {}),
      ...(post.inferredAt ? { inferredAt: true } : {}),
      topicKey,
      topicLabel,
      ...(post.views !== undefined ? { views: post.views } : {}),
      viewsFloor: post.floor,
      ...reportedCounts(new Map(post.n)),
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
    t.ownViews += c.views ?? 0;
    t.ownEng += c.eng;
    if (c.baselineMultiple !== null) t.multiples.push(c.baselineMultiple);
    for (const r of c.replies) t.mentionsMap.set(r.key, r);
  }

  const attributed = new Set(contents.flatMap((c) => c.replies.map((r) => r.key)));
  for (const w of watchReports.values()) {
    const extOnly = w.confirmed.filter((m) => m.role !== "own" && !attributed.has(m.key));
    if (extOnly.length === 0) continue;
    const selfNameLower = w.title.trim().toLowerCase();
    const nonSelfTerm = w.terms.map((t) => t.trim()).find((t) => t.length >= 2 && t.toLowerCase() !== selfNameLower);
    const fallbackLabel = w.kind === "event" ? w.cat || nonSelfTerm || "Community Discussion" : "Community Discussion";
    const label = cleanSnippet(fallbackLabel, 28);
    const key = `topic:${label.toLowerCase()}`;
    const bucket = ensureTopic(w.kind === "creator" ? `topic:discussion:${w.id}` : key, label);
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
    const pf = normalizePlatformId(r.platform);
    const handle = (r.handle?.trim().replace(/^@/, "") || inferHandleFromUrl(r.url)).trim();
    if (!pf || !handle) continue;
    const key = identityKeyOf(pf, handle);
    if (trackedKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ pf, handle, ...(r.url ? { url: r.url } : {}) });
  }
  return out;
}
