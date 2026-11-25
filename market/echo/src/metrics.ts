// Pure computation of event turnout, in-city cross-app backlinks, outward
// mention snapshots (`T+7d` frozen & live), Cartesian `T-7d..T+30d` timelines,
// spike drivers, category interval bands, and city period summaries.

import { type Item, ref, type SitePage, type Take } from "@pol/app-kit";
import type {
  EchoCategoryBand,
  EchoCityRipples,
  EchoEvent,
  EchoEventReport,
  EchoIntervalStat,
  EchoMentionRole,
  EchoMentionView,
  EchoOutwardSummary,
  EchoPeriodKey,
  EchoPeriodSummary,
  EchoSeed,
  EchoSpike,
  EchoTimelineBin,
  EchoTurnout,
  EchoVerdict,
} from "./model.ts";
import {
  type ArcCommentBody,
  type ArcConnectBody,
  type JudgeBody,
  type LiveSayBody,
  type MentionBody,
  type PostNoteBody,
  parseUrlLocally,
  type SnapBody,
} from "./records.ts";

const DAY = 86_400_000;

/** Calendar day offset of `at` relative to `start` in a timezone `zone` minutes ahead of UTC. */
export function dayOf(at: number, start: number, zone: number): number {
  const shift = zone * 60_000;
  return Math.floor((at + shift) / DAY) - Math.floor((start + shift) / DAY);
}

/** Turnout breakdown and `T-14d..T0` cumulative registration curve. */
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

export interface CityRippleContext {
  readonly residents: ReadonlySet<string>;
  readonly moderators: ReadonlySet<string>;
  readonly gardenHandleByDid: ReadonlyMap<string, string>;
  readonly liveSays: readonly Item<LiveSayBody>[];
  readonly liveLeans: readonly Item<object>[];
  readonly liveHides: readonly Item<object>[];
  readonly takes: readonly Take[];
  readonly archiveNotes: readonly { readonly ref: string; readonly kind: "link" | "note"; readonly url?: string; readonly at: number }[];
  readonly archiveFiles: readonly { readonly ref: string; readonly at: number }[];
  readonly arcComments: readonly Item<ArcCommentBody>[];
  readonly arcConnects: readonly Item<ArcConnectBody>[];
  readonly sitePages: readonly Item<SitePage>[];
  readonly postNotes: readonly Item<PostNoteBody>[];
}

export interface ComputedCityRipples {
  readonly ripples: EchoCityRipples;
  readonly timestamps: readonly { readonly at: number; readonly label: string }[];
  readonly archivedUrls: ReadonlySet<string>;
  readonly postReceipts: readonly {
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
  return shortKey.length >= 6 && text.includes(`/events/`) && text.includes(shortKey);
}

/** Computes all in-city cross-app ripples, timestamps, archived URL set, and cross-posted POSSE receipts for an event. */
export function cityRipplesOf(event: EchoEvent, ctx: CityRippleContext): ComputedCityRipples {
  const timestamps: { at: number; label: string }[] = [];

  // 1. Live Q&A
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

  // 2. Tape recordings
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

  // 3. Archive materials, comments & cross-channel connects
  const materialRefs = new Set<string>();
  const archivedUrls = new Set<string>();
  let notesCount = 0;
  let linksCount = 0;
  for (const m of ctx.archiveNotes) {
    materialRefs.add(m.ref);
    if (m.kind === "note") notesCount += 1;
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
  const activeConnects = ctx.arcConnects.filter((c) => c.body.off !== true);
  for (const c of activeConnects) {
    if (c.body.chan === event.id) materialRefs.add(c.body.to);
  }
  const connectsCount = activeConnects.filter((c) => c.body.chan === event.id || materialRefs.has(c.body.to)).length;
  const eventComments = ctx.arcComments.filter((c) => materialRefs.has(c.body.item));
  for (const c of eventComments) timestamps.push({ at: c.at, label: "档案讨论" });

  // 4. Garden pages linking to this event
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

  // 5. Post Studio notes linked to this event
  const notes: {
    ref: string;
    by: string;
    text: string;
    at: number;
    receiptsCount: number;
  }[] = [];
  const postReceipts: {
    by: string;
    at: number;
    text: string;
    platform: string;
    url: string;
    handle?: string;
  }[] = [];
  for (const n of ctx.postNotes) {
    if (!ctx.residents.has(n.by)) continue;
    const matched = n.body.event === event.id || mentionsEventInText(n.body.text, event.id);
    if (!matched) continue;
    const recs = n.body.receipts ?? [];
    notes.push({
      ref: ref(n.by, n.key),
      by: n.by,
      text: n.body.text.slice(0, 140),
      at: n.at,
      receiptsCount: recs.length,
    });
    timestamps.push({ at: n.at, label: "发布台分发" });
    for (const r of recs) {
      if (r.url) {
        postReceipts.push({
          by: n.by,
          at: n.at,
          text: n.body.text.slice(0, 180),
          platform: r.platform,
          url: r.url,
          ...(r.handle ? { handle: r.handle } : {}),
        });
      }
    }
  }

  const materialsCount = notesCount + linksCount + ctx.archiveFiles.length;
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
        files: ctx.archiveFiles.length,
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

function snapAtWindow(snaps: readonly SnapBody[], cutoffMs: number): SnapBody | undefined {
  if (snaps.length === 0) return undefined;
  let chosen: SnapBody | undefined;
  for (const s of snaps) {
    if (s.at <= cutoffMs) chosen = s;
  }
  return chosen ?? snaps[0];
}

export interface MentionFoldContext {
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

/** Folds `echo/mention`, `echo/judge`, and `post/note` receipts into deduplicated mention views with `T+7d` snapshots. */
export function foldMentionsForEvent(ctx: MentionFoldContext): EchoMentionView[] {
  const { event, zone, seed, managers, cityDid } = ctx;
  const ownAccounts = new Set(seed.accounts.map((a) => a.trim().toLowerCase().replace(/^@/, "")).filter(Boolean));
  const hostSet = new Set(event.hosts);

  // Newest valid judge per `<event.id>~<mentionKey>`
  const prefix = `${event.id}~`;
  const judgeByKey = new Map<string, Item<JudgeBody>>();
  for (const j of [...ctx.judges].sort((a, b) => a.at - b.at)) {
    if (!managers.has(j.by) || !j.key.startsWith(prefix)) continue;
    judgeByKey.set(j.key.slice(prefix.length), j);
  }

  // Group raw `echo/mention` records for this event by canonical key
  const grouped = new Map<string, Item<MentionBody>[]>();
  for (const m of ctx.mentions) {
    if (m.body.of !== event.id) continue;
    const list = grouped.get(m.key) ?? [];
    list.push(m);
    grouped.set(m.key, list);
  }

  // Synthesize POSSE receipts from `post/note` when not yet recorded
  const synthesized = new Map<string, { by: string; at: number; url: string; pf: string; author: string; quote: string }>();
  for (const r of ctx.postReceipts) {
    const parsed = parseUrlLocally(r.url);
    if (!parsed || grouped.has(parsed.key) || synthesized.has(parsed.key)) continue;
    synthesized.set(parsed.key, {
      by: r.by,
      at: r.at,
      url: parsed.url,
      pf: parsed.pf,
      author: r.handle ?? "",
      quote: r.text,
    });
  }

  const out: EchoMentionView[] = [];
  const cutoff7d = event.start + 7 * DAY;

  for (const [key, records] of grouped) {
    // Sort records: trusted signers (managers, city) win metadata ties, newest wins within tier
    const tier = (by: string): number => (managers.has(by) ? 3 : by === cityDid ? 2 : 1);
    const ordered = [...records].sort((a, b) => tier(a.by) - tier(b.by) || a.at - b.at);
    const primary = ordered.at(-1) as Item<MentionBody>;
    const earliest = [...records].sort((a, b) => a.at - b.at)[0] as Item<MentionBody>;

    // Merge all snapshots chronologically
    const allSnaps: SnapBody[] = [];
    for (const r of records) {
      for (const sn of r.body.snaps ?? []) allSnaps.push(sn);
    }
    allSnaps.sort((a, b) => a.at - b.at);
    const dedupSnaps: SnapBody[] = [];
    for (const sn of allSnaps) {
      const prev = dedupSnaps.at(-1);
      if (prev && Math.abs(sn.at - prev.at) < 60_000) dedupSnaps[dedupSnaps.length - 1] = sn;
      else dedupSnaps.push(sn);
    }

    const latestSnap = dedupSnaps.at(-1);
    const firstSnap = dedupSnaps[0];
    const snap7d = snapAtWindow(dedupSnaps, cutoff7d);

    const judge = judgeByKey.get(key);
    const signedByManager = records.some((r) => managers.has(r.by));
    const signedByCity = records.some((r) => r.by === cityDid);

    let verdict: EchoVerdict;
    if (judge) {
      verdict = judge.body.v;
    } else if (signedByManager || primary.body.via === "post") {
      verdict = "y";
    } else if (signedByCity) {
      verdict = primary.body.ai ?? "u";
    } else {
      // Ordinary resident paste goes to triage queue until host/coordinator confirms
      verdict = "u";
    }

    const authorClean = (primary.body.author ?? "").trim();
    const authorNorm = authorClean.toLowerCase().replace(/^@/, "");
    const inferredRole: EchoMentionRole =
      primary.body.role ??
      (ownAccounts.has(authorNorm) || records.some((r) => hostSet.has(r.by) && r.body.via === "post") ? "own" : "person");
    const role: EchoMentionRole = judge?.body.role ?? inferredRole;

    const pubAt = primary.body.at ?? firstSnap?.at ?? earliest.at;
    const day = pubAt !== undefined ? dayOf(pubAt, event.start, zone) : null;

    const pairs = latestSnap?.n ?? [];
    const eng = sumPairs(pairs);
    const firstEng = sumPairs(firstSnap?.n);
    const eng7d = day !== null && day <= 7 ? sumPairs(snap7d?.n) : 0;
    const floor = latestSnap?.floor === true;
    const gone = latestSnap?.gone === true;
    const precision: "exact" | "floor" | "revisit" = floor ? "floor" : dedupSnaps.length >= 2 ? "revisit" : "exact";

    const parsedCanonical = parseUrlLocally(primary.body.url);
    const canonicalUrl = parsedCanonical ? parsedCanonical.url : primary.body.url.trim();

    out.push({
      key,
      url: canonicalUrl,
      pf: primary.body.pf,
      ...(pubAt !== undefined ? { at: pubAt } : {}),
      day,
      author: authorClean,
      role,
      title: (primary.body.title ?? "").trim(),
      quote: (primary.body.quote ?? "").trim(),
      via: primary.body.via,
      ...(primary.body.q ? { q: primary.body.q } : {}),
      by: earliest.by,
      ...(primary.body.ai ? { ai: primary.body.ai } : {}),
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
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
      archived: ctx.archivedUrls.has(canonicalUrl),
    });
  }

  for (const [key, syn] of synthesized) {
    const judge = judgeByKey.get(key);
    const verdict: EchoVerdict = judge ? judge.body.v : "y";
    const isOwn = hostSet.has(syn.by) || ownAccounts.has(syn.author.toLowerCase().replace(/^@/, ""));
    const role: EchoMentionRole = judge?.body.role ?? (isOwn ? "own" : "person");
    const day = dayOf(syn.at, event.start, zone);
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
      by: syn.by,
      ...(judge ? { human: judge.body.v } : {}),
      verdict,
      n: [],
      eng: 0,
      eng7d: 0,
      deltaEng: 0,
      floor: false,
      gone: false,
      precision: "exact",
      snapCount: 0,
      archived: ctx.archivedUrls.has(syn.url),
    });
  }

  return out.sort((a, b) => b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0));
}

/** Builds unified `T-7d..T+30d` Cartesian bins and up to 3 spike driver callouts. */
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

/** Computes outward summary metrics, unique non-own authors, and `D0..D+7` sparkline counts. */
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

/** Computes non-ranking `T+7d` interval reference bands across mature same-category (or city-wide) peer events. */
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

/** Builds a factual one-sentence summary with zero fabricated scores or extrapolations. */
export function headlineOf(started: boolean, turnout: EchoTurnout, city: EchoCityRipples, outward: EchoOutwardSummary): string {
  if (!started) {
    return `活动尚未开始：当前已报名 ${turnout.registered} 人${outward.mentions > 0 ? `，已有 ${outward.mentions} 条预热提及` : ""}。`;
  }
  const parts: string[] = [];
  if (turnout.came > 0) {
    const rateStr = turnout.rate !== null ? `（签到率 ${Math.round(turnout.rate * 100)}%）` : "";
    parts.push(`到场 ${turnout.came} 人${rateStr}`);
  } else if (turnout.registered > 0) {
    parts.push(`报名 ${turnout.registered} 人`);
  } else {
    parts.push("暂无签到记录");
  }

  const cityBits: string[] = [];
  if (city.live.questions > 0) cityBits.push(`${city.live.questions} 条现场提问`);
  if (city.tape.takes > 0) cityBits.push(`${city.tape.takes} 段录音`);
  if (city.archive.materials > 0) cityBits.push(`${city.archive.materials} 件档案`);
  if (city.garden.essays.length > 0) cityBits.push(`${city.garden.essays.length} 篇花园长文`);
  if (cityBits.length > 0) {
    parts.push(`城内留下 ${cityBits.join("、")}`);
  } else {
    parts.push("城内暂无沉淀素材");
  }

  if (outward.mentions > 0) {
    const peakStr = outward.peakDay !== null ? `（峰值在第 +${outward.peakDay} 天）` : "";
    parts.push(`城外确认 ${outward.mentions} 条独立提及、${outward.authors} 位作者${peakStr}`);
  } else if (outward.ownMentions > 0) {
    parts.push(`官方发出 ${outward.ownMentions} 条动态`);
  } else {
    parts.push("可随时补充城外相关链接");
  }

  return `${parts.join("；")}。`;
}

/** Computes a city-wide period pulse summary (`30d`, `90d`, or `all`). */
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
