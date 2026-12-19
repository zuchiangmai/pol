import type { CohortExpr, CreatorCredits } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";
import type { EchoCommands } from "./commands.ts";
import type { EchoAccountMode, EchoIdentityTrust } from "./identity.ts";

declare module "cordis" {
  interface Context {
    "model.echo": EchoModel;
    "domain.echo": EchoDomain;
  }
}

export const CAT_MAX = 20;
export const NOTE_MAX = 4000;

export type EchoViewerRole = "visitor" | "resident" | "host" | "coordinator";
export type EchoPeriodKey = "30d" | "90d" | "all";
type EchoSortKey = "start" | "came" | "city" | "out";
export type EchoVerdict = "y" | "n" | "u";
export type EchoMentionRole = "own" | "org" | "person";
export type EchoWatchKind = "event" | "creator";
export type EchoProfileKind = "org" | "person";
export type EchoAccountSourceKind = "post" | "feed" | "public";
export type EchoStance = "support" | "extend" | "critique" | "question";
export type EchoSentiment = "positive" | "neutral" | "negative";

export interface EchoSnapPoint {
  readonly at: number;
  readonly eng: number;
  readonly views?: number;
  readonly viewAt?: number | null;
}

export interface EchoSentimentSummary {
  readonly positive: number;
  readonly neutral: number;
  readonly negative: number;
  readonly total: number;
  readonly positivePct: number;
  readonly neutralPct: number;
  readonly negativePct: number;
}

export interface EchoLiveViewpoint {
  readonly id: string;
  readonly slot: 0 | 1 | 2 | 3;
  readonly title: string;
  readonly thesis: string;
  readonly sentiment: EchoSentiment;
  readonly count: number;
  readonly authors: number;
  readonly sharePct: number;
  readonly quote: string;
  readonly quoteAuthor: string;
  readonly platforms: readonly string[];
}

export interface EchoLiveSummary {
  readonly totalPosts: number;
  readonly totalAuthors: number;
  readonly sentiment: EchoSentimentSummary;
  readonly consensus: string | null;
  readonly viewpoints: readonly EchoLiveViewpoint[];
  readonly emergingCount: number;
  readonly emergingSample: string | null;
  readonly skippedCount?: number;
  readonly lowSample?: boolean;
}

export interface EchoProcessStep {
  readonly id: string;
  readonly date: string;
  readonly title: string;
  readonly desc?: string;
}

export interface EchoViewpoint {
  readonly id: string;
  readonly stance: EchoStance;
  readonly title: string;
  readonly desc?: string;
}

export interface EchoCreatorHandle {
  readonly pf: string;
  readonly handle: string;
  readonly acct?: string;
  readonly id?: string;
  readonly url?: string;
  readonly mode?: EchoAccountMode;
  readonly trust?: EchoIdentityTrust;
  readonly sourceKind?: EchoAccountSourceKind;
}

export interface EchoPlatformStat {
  readonly pf: string;
  readonly count: number;
  readonly eng: number;
  readonly views: number;
  readonly viewsFloor: boolean;
}

export interface EchoCreatorWorkView {
  readonly key: string;
  readonly pf: string;
  readonly at?: number;
  readonly title: string;
  readonly url: string;
  readonly ownEng: number;
  readonly ownViews?: number;
  readonly deltaEng?: number;
  readonly snapCount?: number;
  readonly snaps?: readonly EchoSnapPoint[];
  readonly baselineMultiple?: number | null;
  readonly replyCount: number;
  readonly replyEng: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

export interface EchoCreatorDailyBin {
  readonly date: string;
  readonly ownCount: number;
  readonly ownTitle?: string;
  readonly externalCount: number;
  readonly externalEng: number;
}

export interface EchoCity {
  readonly id: string;
  readonly name: string;
}

export interface EchoCover {
  readonly cid: string;
  readonly type: string;
}

export interface EchoEvent {
  readonly id: string;
  readonly polis: string;
  readonly host: string;
  readonly hosts: readonly string[];
  readonly selfHosted: boolean;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly about: string;
  readonly scope: "" | "link";
  readonly cover: string;
  readonly state: "" | "live" | "ended" | "cancelled";
  readonly started: boolean;
  readonly speakers: readonly string[];
}

export interface EchoTurnout {
  readonly all: number;
  readonly came: number;
  readonly walk: number;
  readonly scan: number;
  readonly manual: number;
  readonly registered: number;
  readonly rate: number | null;
  readonly absent: number;
  readonly regBins: readonly { readonly day: number; readonly added: number; readonly total: number }[];
}

export interface EchoCityRipples {
  readonly total: number;
  readonly retained: boolean;
  readonly live: {
    readonly questions: number;
    readonly leans: number;
    readonly topQuestion: { readonly text: string; readonly leans: number; readonly by: string; readonly at: number } | null;
  };
  readonly tape: {
    readonly takes: number;
    readonly minutes: number;
    readonly transcribed: number;
    readonly translated: number;
  };
  readonly archive: {
    readonly materials: number;
    readonly notes: number;
    readonly links: number;
    readonly files: number;
    readonly comments: number;
    readonly connects: number;
  };
  readonly garden: {
    readonly essays: readonly {
      readonly ref: string;
      readonly by: string;
      readonly handle?: string;
      readonly slug: string;
      readonly title: string;
      readonly at: number;
    }[];
  };
  readonly post: {
    readonly notes: readonly {
      readonly ref: string;
      readonly by: string;
      readonly text: string;
      readonly at: number;
      readonly receiptsCount: number;
    }[];
  };
}

export interface EchoSeed {
  readonly cat: string;
  readonly tags: readonly string[];
  readonly exclude?: readonly string[];
  readonly accounts: readonly string[];
  readonly links: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly steps?: readonly EchoProcessStep[];
  readonly viewpoints?: readonly EchoViewpoint[];
}

export interface EchoRecapCredits extends CreatorCredits {
  readonly from?: readonly string[];
}

export interface EchoMentionView {
  readonly post?: { readonly ref: string; readonly credited?: boolean };
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly at?: number;
  readonly inferredAt?: boolean;
  readonly day: number | null;
  readonly author: string;
  readonly coauthor?: string;
  readonly role: EchoMentionRole;
  readonly title: string;
  readonly quote: string;
  readonly via: "hand" | "search" | "post" | "backlink";
  readonly q?: string;
  readonly by: string;
  readonly ai?: EchoVerdict;
  readonly human?: EchoVerdict;
  readonly verdict: EchoVerdict;
  readonly stance?: EchoStance;
  readonly sentiment?: EchoSentiment;
  readonly step?: string;
  readonly topic?: string;
  readonly replyTo?: string;
  readonly n: readonly (readonly [string, number])[];
  readonly eng: number;
  readonly eng7d: number;
  readonly deltaEng: number;
  readonly views?: number;
  readonly floor: boolean;
  readonly gone: boolean;
  readonly precision: "exact" | "floor" | "revisit";
  readonly firstSnapAt?: number;
  readonly lastSnapAt?: number;
  readonly snapCount: number;
  readonly snaps?: readonly EchoSnapPoint[];
  readonly archived: boolean;
}

export interface EchoTimelineBin {
  readonly day: number;
  readonly incomplete: boolean;
  readonly ownCount: number;
  readonly orgCount: number;
  readonly personCount: number;
  readonly cityCount: number;
  readonly total: number;
  readonly eng: number;
}

export interface EchoSpike {
  readonly day: number;
  readonly count: number;
  readonly label: string;
  readonly mentionKey?: string;
}

export interface EchoIntervalStat {
  readonly q25: number;
  readonly median: number;
  readonly q75: number;
}

export interface EchoCategoryBand {
  readonly label: string;
  readonly peersCount: number;
  readonly ready: boolean;
  readonly came?: EchoIntervalStat;
  readonly city?: EchoIntervalStat;
  readonly mentions7d?: EchoIntervalStat;
}

export interface EchoOutwardSummary {
  readonly mentions: number;
  readonly authors: number;
  readonly ownMentions: number;
  readonly orgMentions: number;
  readonly platforms: readonly string[];
  readonly eng: number;
  readonly views: number;
  readonly viewsFloor: boolean;
  readonly unsure: number;
  readonly mentions7d: number;
  readonly authors7d: number;
  readonly eng7d: number;
  readonly peakDay: number | null;
  readonly spark7d: readonly number[];
}

export interface EchoEventReport {
  readonly event: EchoEvent;
  readonly canManage: boolean;
  readonly seed: EchoSeed;
  readonly turnout: EchoTurnout;
  readonly city: EchoCityRipples;
  readonly steps?: readonly EchoProcessStep[];
  readonly viewpoints?: readonly EchoViewpoint[];
  readonly platformStats?: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded?: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly timeline: readonly EchoTimelineBin[];
  readonly before7Count: number;
  readonly after30Count: number;
  readonly spikes: readonly EchoSpike[];
  readonly band: EchoCategoryBand;
  readonly headline: string;
  readonly note: string;
  readonly noteCredits?: EchoRecapCredits;
  readonly ageDays: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

export interface EchoWatchSummary {
  readonly id: string;
  readonly kind: EchoWatchKind;
  readonly title: string;
  readonly sub: string;
  readonly count: number;
  readonly unsure: number;
  readonly spark: readonly number[];
  readonly sortAt: number;
  readonly eventRef?: string;
  readonly did?: string;
}

export interface EchoEventWatchView {
  readonly kind: "event";
  readonly id: string;
  readonly polis: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly speakers: readonly string[];
  readonly cat: string;
  readonly eventRef?: string;
  readonly canManage: boolean;
  readonly canAddLink: boolean;
  readonly terms: readonly string[];
  readonly exclude: readonly string[];
  readonly accounts: readonly string[];
  readonly links: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly steps: readonly EchoProcessStep[];
  readonly viewpoints: readonly EchoViewpoint[];
  readonly platformStats: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly timeline: readonly EchoTimelineBin[];
  readonly spikes: readonly EchoSpike[];
  readonly turnout?: EchoTurnout;
  readonly city?: EchoCityRipples;
  readonly band?: EchoCategoryBand;
  readonly headline: string;
  readonly note: string;
  readonly noteCredits?: EchoRecapCredits;
  readonly ageDays: number;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
}

export interface EchoCreatorWatchView {
  readonly kind: "creator";
  readonly id: string;
  readonly polis: string;
  readonly ownerDid?: string;
  readonly title: string;
  readonly about: string;
  readonly roleLabel: string;
  readonly did?: string;
  readonly handles: readonly EchoCreatorHandle[];
  readonly domains: readonly string[];
  readonly stewards?: readonly string[];
  readonly stewardRoles?: readonly string[];
  readonly stewardCohort?: CohortExpr;
  readonly memberCohort?: CohortExpr;
  readonly canManage: boolean;
  readonly canEditProfile?: boolean;
  readonly canAddLink: boolean;
  readonly terms: readonly string[];
  readonly exclude: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
  readonly ownPosts: readonly EchoMentionView[];
  readonly externalPosts: readonly EchoMentionView[];
  readonly ownCount: number;
  readonly externalCount: number;
  readonly ampRatio: number | null;
  readonly works: readonly EchoCreatorWorkView[];
  readonly dailyDual: readonly EchoCreatorDailyBin[];
  readonly platformStats: readonly EchoPlatformStat[];
  readonly mentions: readonly EchoMentionView[];
  readonly confirmed: readonly EchoMentionView[];
  readonly pending: readonly EchoMentionView[];
  readonly excluded: readonly EchoMentionView[];
  readonly excludedCount: number;
  readonly outward: EchoOutwardSummary;
  readonly note: string;
  readonly noteCredits?: EchoRecapCredits;
  readonly sentiment?: EchoSentimentSummary;
  readonly liveSummary?: EchoLiveSummary;
  readonly entityKey?: string;
  readonly entitySince?: number;
  readonly entityAccounts?: readonly { readonly platform: string; readonly account: string }[];
}

export interface EchoAccountSummary {
  readonly key: string;
  readonly pf: string;
  readonly handle: string;
  readonly url?: string;
  readonly ownerTitle: string;
  readonly watchId?: string;
  readonly entityIds?: readonly string[];
  readonly entityTitles?: readonly string[];
  readonly oauthId?: string;
  readonly removable?: boolean;
  readonly profileKind?: EchoProfileKind;
  readonly sourceKind?: EchoAccountSourceKind;
  readonly postCount: number;
  readonly views?: number;
  readonly viewsFloor: boolean;
  readonly saves?: number;
  readonly likes?: number;
  readonly platformReplies?: number;
  readonly eng: number;
  readonly topMetrics: readonly (readonly [string, number])[];
  readonly replyCount: number;
  readonly latestAt?: number;
  readonly baselineMultiple: number | null;
  readonly sentiment: EchoSentimentSummary;
}

export interface EchoContentItem {
  readonly key: string;
  readonly watchId: string;
  readonly entityIds?: readonly string[];
  readonly ownerTitle: string;
  readonly accountKey?: string;
  readonly pf: string;
  readonly account: string;
  readonly originalAuthor?: string;
  readonly title: string;
  readonly url: string;
  readonly at?: number;
  readonly inferredAt?: boolean;
  readonly topicKey: string;
  readonly topicLabel: string;
  readonly views?: number;
  readonly viewsFloor: boolean;
  readonly saves?: number;
  readonly likes?: number;
  readonly platformReplies?: number;
  readonly eng: number;
  readonly deltaEng: number;
  readonly snapCount: number;
  readonly snaps: readonly EchoSnapPoint[];
  readonly baselineMultiple: number | null;
  readonly replyCount: number;
  readonly replyEng: number;
  readonly replyAuthors: number;
  readonly skippedCount?: number;
  readonly lowSample?: boolean;
  readonly focusLabel?: string;
  readonly sentiment: EchoSentimentSummary;
  readonly liveSummary: EchoLiveSummary;
  readonly replies: readonly EchoMentionView[];
}

export interface EchoTopicSummary {
  readonly key: string;
  readonly title: string;
  readonly ownPostCount: number;
  readonly externalCount: number;
  readonly views: number;
  readonly eng: number;
  readonly baselineMultiple: number | null;
  readonly sentiment: EchoSentimentSummary;
  readonly liveSummary: EchoLiveSummary;
  readonly contentKeys: readonly string[];
  readonly mentions: readonly EchoMentionView[];
}

export type EchoWatchView = EchoEventWatchView | EchoCreatorWatchView;

export type EchoWatchInput =
  | {
      readonly kind: "event";
      readonly title: string;
      readonly about?: string;
      readonly start: number;
      readonly end?: number;
      readonly eventRef?: string;
      readonly place?: string;
      readonly speakers?: readonly string[];
      readonly cat?: string;
      readonly terms: readonly string[];
      readonly exclude?: readonly string[];
      readonly queries?: readonly string[];
      readonly sources?: readonly string[];
    }
  | {
      readonly kind: "creator";
      readonly title: string;
      readonly about?: string;
      readonly roleLabel?: string;
      readonly did?: string;
      readonly handles: readonly EchoCreatorHandle[];
      readonly domains?: readonly string[];
      readonly stewards?: readonly string[];
      readonly stewardRoles?: readonly string[];
      readonly stewardCohort?: CohortExpr;
      readonly memberCohort?: CohortExpr;
      readonly terms: readonly string[];
      readonly exclude?: readonly string[];
      readonly queries?: readonly string[];
      readonly sources?: readonly string[];
    };

export interface EchoAddLinkOptions {
  readonly accountKey?: string;
  readonly role?: EchoMentionRole;
  readonly step?: string;
  readonly topic?: string;
  readonly stance?: EchoStance;
  readonly replyTo?: string;
}

export interface EchoJudgeMeta {
  readonly step?: string;
  readonly topic?: string;
  readonly stance?: EchoStance;
  readonly replyTo?: string;
}

export interface EchoPeriodSummary {
  readonly key: EchoPeriodKey;
  readonly eventsCount: number;
  readonly selfHostedCount: number;
  readonly selfHostedRate: number | null;
  readonly totalRegistered: number;
  readonly totalCame: number;
  readonly retainedCount: number;
  readonly retainedRate: number | null;
  readonly externalMentions: number;
  readonly externalAuthors: number;
  readonly pendingTotal: number;
}

export interface EchoChannelStatus {
  readonly id: EchoChannelId;
  readonly group: "open" | "global" | "cn" | "web";
  readonly free: boolean;
  readonly on: boolean;
  readonly provider?: string;
}

export interface EchoProviderStatus {
  readonly id: EchoProviderId;
  readonly status: "ok" | "missing" | "invalid";
  readonly from: "city" | "host" | "";
}

export interface EchoAccountSync {
  readonly target: string;
  readonly pf: "ins" | "x" | "wx";
  readonly handle: string;
  readonly lastSuccess: number;
  readonly count: number;
  readonly coverage: "pending" | "recent" | "backfilling" | "complete" | "partial" | "retry" | "paused";
}

export interface EchoAccountAudience {
  readonly target: string;
  readonly pf: "x" | "ins";
  readonly handle: string;
  readonly followers: number;
  readonly at: number;
  readonly change?: number;
  readonly history: readonly { readonly at: number; readonly count: number }[];
}

export interface EchoServiceView {
  readonly audiences?: readonly EchoAccountAudience[];
  readonly sync?: readonly EchoAccountSync[];
  readonly channels: readonly EchoChannelStatus[];
  readonly providers: readonly EchoProviderStatus[];
  readonly caps: { readonly run: number; readonly month: number };
  readonly usage: { readonly month: string; readonly calls: number };
}

export interface EchoJobView {
  readonly event: string;
  readonly state: "running" | "judging" | "done" | "stopped" | "failed";
  readonly at: number;
  readonly done?: number;
  readonly calls: number;
  readonly max: number;
  readonly found: number;
  readonly kept: number;
  readonly unsure: number;
  readonly excluded: number;
  readonly error?: string;
  readonly channels: readonly {
    readonly id: string;
    readonly status: "queued" | "running" | "done" | "skipped" | "failed";
    readonly found: number;
    readonly why?: string;
  }[];
}

export interface EchoPref {
  readonly period: EchoPeriodKey;
  readonly sort: EchoSortKey;
  readonly intro: boolean;
  readonly dismissedJobAt?: number;
}

interface EchoUntrackedEvent {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string | undefined;
  readonly place: string;
  readonly about: string;
  readonly scope: "" | "link";
  readonly speakers: readonly string[];
  readonly canManage: boolean;
  readonly came: number;
  readonly registered: number;
}

export interface EchoResidentOption {
  readonly did: string;
  readonly name?: string;
  readonly handle?: string;
}

interface EchoPersonNode {
  readonly id: string;
  readonly did?: string;
  readonly name: string;
  readonly handle?: string;
  readonly resident: boolean;
  readonly roles: readonly string[];
  readonly identities: readonly EchoCreatorHandle[];
  readonly ownPostCount: number;
  readonly replyCount: number;
  readonly views: number;
  readonly eng: number;
  readonly latestAt?: number;
}

interface EchoIdentityInput {
  readonly acct: string;
  readonly actorDid?: string;
  readonly actorName?: string;
  readonly url?: string;
  readonly id?: string;
  readonly off?: boolean;
}

export interface EchoDomainSnapshot {
  readonly accountsByDid: Readonly<Record<string, readonly EchoCreatorHandle[]>>;
  readonly people: readonly EchoPersonNode[];
  readonly eventEchoes: Readonly<
    Record<string, { readonly mentions: number; readonly authors: number; readonly eng: number; readonly views: number }>
  >;
  readonly workEchoes: Readonly<Record<string, { readonly replies: number; readonly eng: number; readonly views: number }>>;
}

export interface EchoDomain {
  readonly graph: Source<EchoDomainSnapshot>;
}

export interface Echo {
  readonly loaded?: boolean;
  readonly syncing?: boolean;
  readonly city: EchoCity | null;
  readonly me: string | undefined;
  readonly viewerRole: EchoViewerRole;
  readonly steward: boolean;
  readonly aiAvailable: boolean;
  readonly echoServiceAvailable: boolean;
  readonly events: readonly EchoEvent[];
  readonly myEvents: readonly EchoEvent[];
  readonly untrackedEvents: readonly EchoUntrackedEvent[];
  readonly residents: readonly EchoResidentOption[];
  readonly badgeOptions?: readonly { readonly id: string; readonly title: string }[];
  readonly reports: ReadonlyMap<string, EchoEventReport>;
  readonly watches: readonly EchoWatchSummary[];
  readonly watchReports: ReadonlyMap<string, EchoWatchView>;
  readonly periods: Readonly<Record<EchoPeriodKey, EchoPeriodSummary>>;
  readonly categories: readonly string[];
  readonly covers: ReadonlyMap<string, EchoCover>;
  readonly service: EchoServiceView | null;
  readonly jobs: ReadonlyMap<string, EchoJobView>;
  readonly accounts?: readonly EchoAccountSummary[];
  readonly contents?: readonly EchoContentItem[];
  readonly topics?: readonly EchoTopicSummary[];
  readonly people?: readonly EchoPersonNode[];
  readonly sentiment?: EchoSentimentSummary;
  readonly discoveredAccounts?: readonly EchoCreatorHandle[];
}

export interface EchoRecapRow {
  readonly event: string;
  readonly inCity: number;
  readonly outside: number;
  readonly pending: number;
}

export interface EchoRecap {
  readonly loaded: boolean;
  readonly rows: ReadonlyMap<string, EchoRecapRow>;
}

export interface EchoModel {
  readonly sources: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref>; readonly recap: Source<EchoRecap> };
  readonly domainGraph: Source<EchoDomainSnapshot>;
  readonly commands: EchoCommands;
  pollJob(event: string): Promise<void>;
}
