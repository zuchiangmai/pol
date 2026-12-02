import type { Source } from "@pol/app-kit/source";
import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";

declare module "cordis" {
  interface Context {
    "model.echo": EchoModel;
  }
}

export const CAT_MAX = 20;
export const NOTE_MAX = 4000;

export type EchoViewerRole = "visitor" | "resident" | "host" | "coordinator";
export type EchoPeriodKey = "30d" | "90d" | "all";
export type EchoSortKey = "start" | "came" | "city" | "out";
export type EchoVerdict = "y" | "n" | "u";
export type EchoMentionRole = "own" | "org" | "person";
export type EchoWatchKind = "event" | "creator";
export type EchoStance = "support" | "extend" | "critique" | "question";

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
  readonly url?: string;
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
  readonly replyCount: number;
  readonly replyEng: number;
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
  /** Daily cumulative pre-event sign-ups (`day` from `-14` to `0`). */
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

export interface EchoMentionView {
  readonly key: string;
  readonly url: string;
  readonly pf: string;
  readonly at?: number;
  readonly day: number | null;
  readonly author: string;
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
  readonly ageDays: number;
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
  readonly ageDays: number;
}

export interface EchoCreatorWatchView {
  readonly kind: "creator";
  readonly id: string;
  readonly polis: string;
  readonly title: string;
  readonly about: string;
  readonly roleLabel: string;
  readonly did?: string;
  readonly handles: readonly EchoCreatorHandle[];
  readonly domains: readonly string[];
  readonly canManage: boolean;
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
      readonly terms: readonly string[];
      readonly exclude?: readonly string[];
      readonly queries?: readonly string[];
      readonly sources?: readonly string[];
    };

export interface EchoAddLinkOptions {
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

export interface EchoServiceView {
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
}

/** A calendar event in this city that has not yet had Echo research triggered. */
export interface EchoUntrackedEvent {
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

/** A city resident option for binding a `creator` watch to a `did:zu` identity. */
export interface EchoResidentOption {
  readonly did: string;
  readonly handle?: string;
}

export interface Echo {
  /** False while the local projection has not completed its first fold. */
  readonly loaded?: boolean;
  readonly city: EchoCity | null;
  readonly me: string | undefined;
  readonly viewerRole: EchoViewerRole;
  readonly steward: boolean;
  readonly aiAvailable: boolean;
  readonly echoServiceAvailable: boolean;
  /** Started calendar events that have triggered Echo research (newest first). */
  readonly events: readonly EchoEvent[];
  /** Triggered events hosted or joined by `me` (newest first). */
  readonly myEvents: readonly EchoEvent[];
  /** Calendar events that have not yet triggered Echo research, available for one-step import. */
  readonly untrackedEvents: readonly EchoUntrackedEvent[];
  /** Current city residents with optional Garden handles for binding creator watches. */
  readonly residents: readonly EchoResidentOption[];
  /** Full per-event report map keyed by event ref (`<hostDid>~<key>`), including upcoming events for host seed setup. */
  readonly reports: ReadonlyMap<string, EchoEventReport>;
  /** Unified flat watch summaries tagged as `event` or `creator`, sorted by recent activity. */
  readonly watches: readonly EchoWatchSummary[];
  /** Detailed watch views keyed by watch or event ref (`<did>~<key>`). */
  readonly watchReports: ReadonlyMap<string, EchoWatchView>;
  readonly periods: Readonly<Record<EchoPeriodKey, EchoPeriodSummary>>;
  readonly categories: readonly string[];
  readonly covers: ReadonlyMap<string, EchoCover>;
  readonly service: EchoServiceView | null;
  readonly jobs: ReadonlyMap<string, EchoJobView>;
}

/** One event's echo in a line for its recap: what the city made of it, how often it was mentioned outside, and what waits to be judged. */
export interface EchoRecapRow {
  readonly event: string;
  readonly inCity: number;
  readonly outside: number;
  readonly pending: number;
}

/** The recap lines, by event ref: only for events with echo switched on while the city runs its echo service. */
export interface EchoRecap {
  readonly loaded: boolean;
  readonly rows: ReadonlyMap<string, EchoRecapRow>;
}

export interface EchoModel {
  readonly sources: { readonly echo: Source<Echo>; readonly pref: Source<EchoPref>; readonly recap: Source<EchoRecap> };
  setPref<K extends keyof EchoPref>(key: K, value: EchoPref[K]): Promise<void>;
  /** Saves category, tags, official accounts, links, and queries for an event (host or coordinator). */
  saveSeed(event: string, seed: Partial<EchoSeed>): Promise<void>;
  /** Creates or updates an `event` or `creator` watch (coordinator, event initiator, or bound `did:zu` creator). */
  saveWatch(input: EchoWatchInput, existingId?: string): Promise<string>;
  /** Updates process steps and viewpoints on an event watch (coordinator or event initiator). */
  saveEventStructure(
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ): Promise<void>;
  /** Adds an external mention URL into a watch's post collection (resident for events; coordinator or bound `did:zu` creator for creators). */
  addLink(targetId: string, url: string, opts?: EchoAddLinkOptions): Promise<void>;
  /** Confirms, rejects, marks unsure, or reassigns step/viewpoint/work for mentions of a watch (manager). */
  judge(targetId: string, keys: readonly string[], verdict: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta): Promise<void>;
  /** Refreshes engagement snapshots for confirmed mentions of a watch via `svc.echo` (manager). */
  revisit(targetId: string): Promise<number>;
  /** Saves confirmed external mentions into the city's `/archive` channel (manager). */
  keep(targetId: string, keys: readonly string[], hide: boolean): Promise<void>;
  /** Saves a private recap draft on this device (manager). */
  saveNote(targetId: string, text: string): Promise<void>;
  /** Publishes the recap note into the `/archive` channel (manager). */
  publishNote(targetId: string, title: string, text: string): Promise<void>;
  /** Suggests multi-angle search queries via `svc.ai` (or deterministic fallback). */
  suggest(targetId: string, terms: readonly string[]): Promise<string[]>;
  /** Starts a multi-channel discovery run for an event via `svc.echo` (coordinator). */
  listen(event: string, seed: EchoSeed, maxCalls: number): Promise<void>;
  /** Starts a multi-channel discovery run for any `event` or `creator` watch via `svc.echo` (coordinator). */
  listenWatch(watchId: string, maxCalls: number): Promise<void>;
  /** Cancels an active discovery run via `svc.echo` (coordinator). */
  stop(event: string): Promise<void>;
  /** Polls active job progress for `event` from `svc.echo`. */
  pollJob(event: string): Promise<void>;
  /** Refreshes `svc.echo` channel/provider/quota state. */
  refreshService(): Promise<void>;
  /** Sets or clears a provider API key on `svc.echo` (coordinator). */
  setProviderKey(provider: EchoProviderId, key: string): Promise<void>;
  /** Updates per-run and monthly call caps on `svc.echo` (coordinator). */
  saveCaps(run: number, month: number): Promise<void>;
}
