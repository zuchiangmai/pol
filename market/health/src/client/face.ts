// What 健康's registration hands its page (index.ts): the sources the page draws from, as hooks, and narrow actions.
// Everything that touches the browser, the encrypted database, pollers, timers, or subscriptions lives in wire.ts
// and controller.ts, never in React components. Types only.

import type { MainProps, Source } from "@pol/ui";
import type { AppleState } from "./apple-state.ts";
import type { DbClient, DbStatus } from "./db/client.ts";
import type { BodyScan, Counts, LatestRow, MetricHit, ReviewItem } from "./db/handlers.ts";
import type { TakeState } from "./db/handoff.ts";
import type { Env as BrowserEnv } from "./env.ts";
import type { ExportRow } from "./export-csv.ts";
import type { RestoreResult } from "./export-flow.ts";
import type { BatchPreview, BatchRow, SourceSummary } from "./lib/health/db/batches.ts";
import type { InboxState } from "./lib/health/inbox.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import type { Live as LanLive } from "./lib/health/sync/lan.ts";
import type { SyncResult, Whoop, WhoopStatus } from "./lib/health/whoop/sync.ts";
import type { Join, LinkFlow, Received } from "./link-flow.ts";
import type { Listed } from "./link-log.ts";
import type { Outcome as OcrOutcome, Stage as OcrStage } from "./ocr-flow.ts";
import type { Profile } from "./profile.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import type { Profile as SecaProfile, SecaSelf } from "./seca-self-flow.ts";
import type { SelfCode } from "./self-flow.ts";

export interface BoardSnap {
  readonly rows: LatestRow[] | null;
  readonly counts: Counts | null;
  readonly scans: BodyScan[] | null;
  readonly readFailed: boolean;
  readonly fresh: number;
  readonly dropped: number;
}

export interface SourcesSnap {
  readonly list: SourceSummary[] | null;
  readonly failed: boolean;
}

export interface ProfileSnap {
  readonly profile: Profile;
  readonly height: number | null;
  readonly weight: number | null;
}

export interface SyncSnap {
  readonly enabled: boolean;
  readonly paused: boolean;
}

export interface ReviewSnap {
  readonly items: ReviewItem[] | null;
  readonly known: ReadonlyMap<string, MetricHit>;
  readonly failed: boolean;
}

export type SecaWaitOutcome = "ready" | "timeout" | "replaced" | "failed" | "cancelled" | "error";

export interface HealthActions {
  readonly canRegister: boolean;
  readonly receiving: boolean;
  readonly devicePrefix: string;
  readonly whoopRedirect: string;
  readonly ocrBase: string;
  now(): number;
  go(path: string): void;
  toast(text: string, bad?: boolean): void;
  copy(text: string): Promise<boolean>;
  qr(text: string): Promise<string>;
  saveFile(name: string, blob: Blob): void;
  shareFile(file: File): Promise<"shared" | "cancelled" | "unsupported" | "failed">;
  openScan(title: string, hint: string, onCode: (code: string) => true | string | Promise<true | string>): void;
  closeScan(): void;
  /** Activates DB open, pinch blocker, and pollers while HealthApp is mounted; returns a cleanup. */
  mount(): () => void;
  /** Tells the controller which route is currently open (so seca/whoop pages own their own sync). */
  setRoute(sub: string): void;
  retryDb(): Promise<void>;
  take(): void;
  refresh(): void;
  dismissFresh(): void;
  boost(): void;
  /* Metrics, manual entry, editing, review */
  metricsByCode(codes: string[]): Promise<MetricHit[]>;
  searchMetrics(q: string, manual?: boolean): Promise<MetricHit[]>;
  enterManual(entries: Parameters<DbClient["rpc"]["enterManual"]>[0]["entries"]): ReturnType<DbClient["rpc"]["enterManual"]>;
  editManual(
    key: Parameters<DbClient["rpc"]["editManual"]>[0]["key"],
    entry: Parameters<DbClient["rpc"]["editManual"]>[0]["entry"],
  ): Promise<void>;
  removeManual(key: { code: string; start_ms: number }): Promise<void>;
  confirmReview(args: Parameters<DbClient["rpc"]["confirmReview"]>[0]): Promise<void>;
  discardReview(importId: number): Promise<void>;
  reloadReview(): Promise<void>;
  /* Sources, export, backup */
  batches(connector: string): Promise<BatchRow[]>;
  batch(importId: number, limit: number): Promise<BatchPreview>;
  eraseBatch(importId: number): Promise<void>;
  eraseSource(connector: string): Promise<void>;
  exportRows(from: number): Promise<ExportRow[]>;
  makeBackup(password: string): Promise<Blob>;
  restoreBackup(file: File, password: string): Promise<RestoreResult>;
  /* Profile */
  getProfile(): Promise<Profile>;
  setProfile(patch: Profile): Promise<void>;
  reloadProfile(): Promise<void>;
  /* Identity, self-service, seca */
  identityCode(): ReturnType<KeyStore["identityCode"]>;
  requestSelfCode(device: string): Promise<SelfCode>;
  secaIdp(): ReturnType<SecaSelf["idp"]>;
  secaPending(): ReturnType<SecaSelf["pending"]>;
  secaRegister(profile: SecaProfile): ReturnType<SecaSelf["register"]>;
  secaShouldWarn(): ReturnType<SecaSelf["shouldWarn"]>;
  secaStart(device: string): ReturnType<SecaSelf["start"]>;
  secaWait(signal: AbortSignal): Promise<SecaWaitOutcome>;
  secaCancel(): Promise<void>;
  secaPdfFor(device: string, at: number): Promise<string | null>;
  /* WHOOP */
  whoopConnect(clientId: string, clientSecret: string): Promise<void>;
  whoopComplete(q: URLSearchParams): ReturnType<Whoop["complete"]>;
  whoopSync(opts?: { force?: boolean }): Promise<SyncResult>;
  whoopDisconnect(): Promise<void>;
  whoopTakeQuery(): URLSearchParams;
  reloadWhoop(): Promise<void>;
  /* Apple Health & OCR */
  importApple(file: File): Promise<void>;
  clearApple(): void;
  ocrCached(): Promise<boolean>;
  ocrImport(file: File, onStage: (s: OcrStage, done?: number, total?: number) => void, signal: AbortSignal): Promise<OcrOutcome>;
  /* Link & LAN sync */
  linkHasAccount(): Promise<boolean>;
  linkAccountId(): Promise<string | null>;
  linkJoin(): ReturnType<LinkFlow["join"]>;
  linkWait(j: Join, stopped: () => boolean): ReturnType<LinkFlow["wait"]>;
  linkAdopt(got: Received, replaces: boolean): Promise<void>;
  linkRead(code: string): ReturnType<LinkFlow["read"]>;
  linkGive(link: { channel: string; pk: Uint8Array }): ReturnType<LinkFlow["give"]>;
  reloadLinks(): Promise<void>;
  syncUpdate(fn: (s: { enabled: boolean; paused: boolean }) => void): Promise<void>;
  lanAnswer(device: string, allow: boolean): Promise<void>;
}

/** The page's wiring: made the first time the page is drawn, and again when the person on the device changes. */
export type Wiring =
  | { readonly k: "idle" }
  | { readonly k: "opening" }
  | { readonly k: "failed" }
  | { readonly k: "ready"; readonly actions: HealthActions };

export interface HealthFace {
  readonly hooks: {
    readonly wiring: Source<Wiring>;
    readonly db: Source<DbStatus>;
    readonly inbox: Source<InboxState>;
    readonly scan: Source<ScanAsk | null>;
    readonly take: Source<TakeState>;
    readonly apple: Source<AppleState>;
    readonly lan: Source<LanLive>;
    readonly board: Source<BoardSnap>;
    readonly sources: Source<SourcesSnap>;
    readonly profile: Source<ProfileSnap | null>;
    readonly whoop: Source<WhoopStatus | null>;
    readonly sync: Source<SyncSnap | null>;
    readonly links: Source<Listed | null>;
    readonly review: Source<ReviewSnap>;
    readonly drops: Source<number>;
    readonly clock: Source<number>;
  };
  readonly env: BrowserEnv;
  href(): string;
  leave(url: string): void;
  reload(): void;
  copy(text: string): Promise<boolean>;
  rewire(): void;
}

export type HealthProps = MainProps<HealthFace, "health">;
export type T = HealthProps["t"];

/** Hooks + narrow actions passed down to HealthApp and screen components via props (no Deps, no React contexts). */
export type HealthHooks = Pick<
  HealthProps,
  | "useDb"
  | "useInbox"
  | "useScan"
  | "useTake"
  | "useApple"
  | "useLan"
  | "useBoard"
  | "useSources"
  | "useProfile"
  | "useWhoop"
  | "useSync"
  | "useLinks"
  | "useReview"
  | "useDrops"
  | "useClock"
>;

export interface HealthKit extends HealthHooks {
  readonly a: HealthActions;
}
