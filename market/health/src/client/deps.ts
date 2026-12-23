import type { Cell } from "@pol/app-kit";
import { qr } from "@pol/qr";
import type { HealthModel } from "../model.ts";
import { accountKeyStore } from "./account-keys.ts";
import { createAiClient } from "./ai/ai-client.ts";
import { type AiService, createAiService } from "./ai/ai-flow.ts";
import { type ChatRun, type ChatRuns, createChatRuns } from "./chat/chat-run.ts";
import { type ReportTerms, reportTerms } from "./chat/report-terms.ts";
import { COUNT_HOSTS, COUNT_LIVE, type Counter, createCounter, platformOf } from "./count.ts";
import { createDbClient, type DbClient } from "./db/client.ts";
import type { Channel } from "./db/handoff.ts";
import { browserLock, browserTabs } from "./db/tabs.ts";
import { type BikeSelf, createBikeSelf, type LiveHandlers, openLive } from "./devices/bike/bike-flow.ts";
import { createDynamoSelf, type DynamoLive, type DynamoSelf, openDynamoLive } from "./devices/dynamo/dynamo-flow.ts";
import { createFdSelf, type FdSelf } from "./devices/forcedecks/fd-self-flow.ts";
import { createSecaSelf, type SecaSelf } from "./devices/seca/seca-self-flow.ts";
import { type BackupNotes, backupNotes } from "./export/backup-reminder.ts";
import { createAccount, type HealthAccount, partitioned } from "./lib/account.ts";
import { sharedLimit } from "./lib/ai/shared-limit.ts";
import { boxOf } from "./lib/box.ts";
import { writeClip } from "./lib/clip.ts";
import { createLink, type Link } from "./lib/health/cloud/link.ts";
import { createInbox, type Inbox } from "./lib/health/inbox.ts";
import type { HealthOs } from "./lib/health/os.ts";
import { OURA } from "./lib/health/oura/provider.ts";
import { POLAR } from "./lib/health/polar/provider.ts";
import type { Net } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { browserRtc, relayOf, runLan } from "./lib/health/sync/browser.ts";
import { createSessionHost } from "./lib/health/sync/host.ts";
import { createLan, type Lan } from "./lib/health/sync/lan.ts";
import { webName } from "./lib/health/sync/names.ts";
import { WAHOO } from "./lib/health/wahoo/provider.ts";
import { createWhoop, type Whoop } from "./lib/health/whoop/sync.ts";
import { WITHINGS } from "./lib/health/withings/provider.ts";
import { backendNet, v02Config } from "./lib/net.ts";
import { publicUrl } from "./lib/site.ts";
import { createLibrarySync, type LibrarySync } from "./library/library-sync.ts";
import { type LinkFlow, linkFlow } from "./link/link-flow.ts";
import { createLinkLog, type Listed } from "./link/link-log.ts";
import { createProfile, type ProfileStore } from "./profile.ts";
import { createRoomSelf, type RoomSelf, roomLocks } from "./room/room-flow.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import { spaceScratch } from "./scratch.ts";
import type { AppleState } from "./sources/apple-state.ts";
import { createSyncStore, type SyncStore } from "./sync-store.ts";
import { VERSION } from "./version.ts";
import { clearOpfsHealth, isWipeMsg, type WipeMsg, type WipeResult, wipe } from "./wipe.ts";

export type HealthShell = HealthOs & {
  go(path: string): void;
  toast(text: string, bad?: boolean): void;
};

interface Draft {
  text: string;
  data?: { label: string; text: string };
}

export interface Deps {
  shell: HealthShell;
  db: Pick<
    DbClient,
    | "rpc"
    | "status"
    | "subscribe"
    | "open"
    | "close"
    | "longOp"
    | "onProgress"
    | "pin"
    | "working"
    | "yieldTo"
    | "onChanged"
    | "shared"
    | "leading"
    | "stuck"
  >;
  channel(): Channel | null;
  keys: Pick<KeyStore, "registeredPk" | "register" | "post" | "identityCode" | "drops">;
  account: HealthAccount;
  link: LinkFlow;
  linkRecords: { list(): Promise<Listed> };
  forgetAccount(): Promise<void>;
  inbox: Pick<Inbox, "pollOnce" | "state" | "subscribe">;
  chat: ChatRuns;
  report: { put(file: File): void; take(): File | null };
  draft: { put(draft: Draft): void; take(): Draft | null };
  chatOpen: { session: string | null };
  seca: SecaSelf;
  fd: FdSelf;
  bike: BikeSelf;
  dynamo: DynamoSelf;
  room: RoomSelf;
  bikeLive(device: string, on: LiveHandlers): () => void;
  dynamoLive(device: string, on: DynamoLive): () => void;
  canRegister: boolean;
  receiving: boolean;
  now(): number;
  lock?<T>(name: string, fn: () => Promise<T>): Promise<T>;
  qr(text: string): Promise<string>;
  scan(title: string, hint: string, onCode: (code: string) => true | string | Promise<true | string>): void;
  closeScan(): void;
  apple: Pick<Cell<AppleState>, "getSnapshot" | "set">;
  blockPinch(): () => void;
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  online(): boolean;
  onOnline(fn: () => void): () => void;
  onPageShow(fn: () => void): () => void;
  onPageHide(fn: () => void): () => void;
  devicePrefix: string;
  save(name: string, blob: Blob): void;
  ai: AiService;
  whoop: Whoop;
  whoopRedirect: string;
  oura: Link;
  ouraRedirect: string;
  withings: Link;
  withingsRedirect: string;
  polar: Link;
  polarRedirect: string;
  wahoo: Link;
  wahooRedirect: string;
  takeQuery(): URLSearchParams;
  takeHash(): string;
  libLink: { put(id: string): void; take(): string | null };
  leave(url: string): void;
  copy(text: string): Promise<boolean>;
  reportTerms: ReportTerms;
  profile: ProfileStore;
  sync: SyncStore;
  lan: Lan;
  runLan(): () => void;
  onLanSynced(fn: () => void): () => void;
  shareFile(file: File): Promise<"shared" | "cancelled" | "unsupported" | "failed">;
  backups: BackupNotes;
  wipe(): Promise<WipeResult>;
  onWipe(fn: (m: WipeMsg) => void): () => void;
  reload(): void;
  keepOpen(): () => void;
  count: Counter;
  runCount(): () => void;
  library: LibrarySync;
}

function lanName(): string {
  const n = typeof navigator !== "undefined" ? navigator : undefined;
  const brands = (n as { userAgentData?: { brands?: { brand: string }[] } } | undefined)?.userAgentData?.brands;
  return webName(n?.userAgent ?? "", brands);
}

const DEVICE_SLOT = "device";

export const dropOldModels = (
  store: Pick<CacheStorage, "delete"> | undefined = typeof caches === "undefined" ? undefined : caches,
): Promise<boolean> => (store ? store.delete("health-models-v1").catch(() => false) : Promise.resolve(false));

export function createDeps(
  shell: Pick<HealthShell, "go" | "toast">,
  model: Pick<HealthModel, "secret" | "scratch"> & { clear?(): Promise<void> },
  sinks: {
    scan: Pick<Cell<ScanAsk | null>, "set">;
    apple: Pick<Cell<AppleState>, "getSnapshot" | "set">;
    chat: Pick<Cell<ChatRun | null>, "getSnapshot" | "set">;
  },
  backend: Net = backendNet(),
  lasting = false,
): Deps {
  void dropOldModels();
  const box = boxOf(() => model.secret());
  const scratch: HealthOs["scratch"] = spaceScratch(model.scratch);
  const own = partitioned(scratch, `p:${DEVICE_SLOT}`);
  const account = createAccount({ scratch: own, box });
  const os: HealthShell = {
    me: () => ({ id: DEVICE_SLOT, name: "" }),
    detach: (type, body) => account.detach(type, body ?? {}),
    box,
    scratch,
    go: (path) => shell.go(path),
    toast: (text, bad) => shell.toast(text, bad),
  };
  const keys = accountKeyStore({ scratch: own, detach: os.detach }, account, backend);
  const links = createLinkLog({ scratch: own, box });
  const db = createDbClient({ os, tabs: browserTabs(), version: VERSION });
  const ingest = async (doc: Record<string, unknown>) =>
    (await db.rpc.ingest({ doc })).outcome === "seen" ? ("seen" as const) : ("saved" as const);
  const uids = async (): Promise<string[]> => {
    const a = await account.get(false);
    return a ? [a.id] : [];
  };
  const lock = browserLock();
  const inbox = createInbox({
    os,
    keys,
    net: backend,
    labKeys: v02Config()?.labKeys ?? [],
    ingest,
    uids,
    att: { key: v02Config()?.attKey ?? null, iss: backend.aud },
  });
  const whoopRedirect = publicUrl("/health/whoop");
  const whoop = createWhoop({
    scratch,
    box,
    net: backend,
    importRows: (userId, rows) => db.rpc.importWhoop({ userId, rows }),
    redirect: whoopRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
    lock,
  });
  const ouraRedirect = publicUrl("/health/oura");
  const oura = createLink(OURA, {
    scratch,
    box,
    net: backend,
    importRows: (userId, rows) => db.rpc.importLink({ connector: "oura", userId, rows }),
    redirect: ouraRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
    lock,
  });
  const withingsRedirect = publicUrl("/health/withings");
  const withings = createLink(WITHINGS, {
    scratch,
    box,
    net: backend,
    importRows: (userId, rows) => db.rpc.importLink({ connector: "withings", userId, rows }),
    redirect: withingsRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
    lock,
  });
  const polarRedirect = publicUrl("/health/polar");
  const polar = createLink(POLAR, {
    scratch,
    box,
    net: backend,
    importRows: (userId, rows) => db.rpc.importLink({ connector: "polar", userId, rows }),
    redirect: polarRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
    lock,
  });
  const wahooRedirect = publicUrl("/health/wahoo");
  const wahoo = createLink(WAHOO, {
    scratch,
    box,
    net: { base: "", fetch: (input, init) => fetch(input, init) },
    importRows: (userId, rows) => db.rpc.importLink({ connector: "wahoo", userId, rows }),
    redirect: wahooRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
    lock,
  });
  const profile = createProfile({
    scratch,
    box,
    changed: async () => {
      await seca.forget();
      await fd.forget();
      await bike.forget();
      await dynamo.forget();
      await room.forget();
    },
    stamp: () => sync.stamp(),
  });
  const sync: SyncStore = createSyncStore({
    scratch,
    own,
    box,
    profile,
    whoop,
    nextAt: async (now) => (await db.rpc.nextAt({ now })).at,
    now: () => Date.now(),
  });
  const lan = createLan({
    amk: () => account.amk(),
    deviceId: () => sync.deviceId(),
    state: () => sync.state(),
    host: async () => createSessionHost({ deviceId: await sync.deviceId(), db: db.rpc, kept: sync }),
    relay: relayOf(backend),
    rtc: browserRtc,
    now: () => Date.now(),
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    name: lanName(),
    synced: () => {
      for (const f of lanSynced) f();
    },
  });
  const lanSynced = new Set<() => void>();
  const wipeHeard = new Set<(m: WipeMsg) => void>();
  let wipeCh: Channel | null | undefined;
  const wipeChannel = (): Channel | null => {
    if (wipeCh !== undefined) return wipeCh;
    wipeCh = typeof BroadcastChannel === "undefined" ? null : (new BroadcastChannel(`health:${DEVICE_SLOT}`) as Channel);
    if (wipeCh)
      wipeCh.onmessage = (e) => {
        if (isWipeMsg(e.data)) for (const fn of [...wipeHeard]) fn(e.data);
      };
    return wipeCh;
  };
  const seca = createSecaSelf({
    scratch: own,
    keys,
    net: backend,
    ingest,
    me: async () => (await account.get(false))?.id ?? "",
    now: () => Date.now(),
  });
  const fd = createFdSelf({
    scratch: own,
    keys,
    net: backend,
    ingest,
    profile: () => profile.get(),
    me: async () => (await account.get(false))?.id ?? "",
    now: () => Date.now(),
  });
  const bike = createBikeSelf({
    scratch: own,
    keys,
    net: backend,
    ingest,
    me: async () => (await account.get(false))?.id ?? "",
    now: () => Date.now(),
  });
  const dynamo = createDynamoSelf({
    scratch: own,
    keys,
    net: backend,
    ingest,
    me: async () => (await account.get(false))?.id ?? "",
    now: () => Date.now(),
  });
  const room = createRoomSelf({
    scratch: own,
    box,
    keys,
    net: backend,
    importRoom: (a) => db.rpc.importRoom(a),
    eraseRoomStay: (stay) => db.rpc.eraseRoomStay({ stay }),
    now: () => Date.now(),
    tz: (at) => -new Date(at).getTimezoneOffset(),
    locks: roomLocks(),
  });
  let held: File | null = null;
  let draft: Draft | null = null;
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const standalone =
    (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
    (nav as { standalone?: boolean } | undefined)?.standalone === true;
  const count = createCounter({
    kept: own,
    net: backend,
    live: COUNT_LIVE && lasting && typeof location !== "undefined" && COUNT_HOSTS.includes(location.hostname),
    locks: nav?.locks,
    now: () => Date.now(),
    gpc: (nav as { globalPrivacyControl?: boolean } | undefined)?.globalPrivacyControl === true,
    platform: platformOf(nav?.userAgent ?? "", standalone, nav?.maxTouchPoints ?? 0),
    version: VERSION,
    jitter: () => new Promise((r) => setTimeout(r, Math.random() * 60_000)),
  });
  const library = createLibrarySync({
    rpc: db.rpc,
    net: backend,
    now: () => Date.now(),
    ready: () => db.status().state === "ready",
    onReady: (fn) => db.subscribe(fn),
    autoOff: () => db.rpc.libFlags().then((f) => f.autoOff),
    online(fn) {
      addEventListener("online", fn);
      return () => removeEventListener("online", fn);
    },
    lock,
  });
  lanSynced.add(() => void library.sync());
  return {
    count,
    library,
    backups: backupNotes(own),
    runCount() {
      const go = () => void count.checkIn();
      const idle = typeof requestIdleCallback === "function" ? requestIdleCallback(go, { timeout: 10_000 }) : undefined;
      const later = idle === undefined ? setTimeout(go, 3_000) : undefined;
      const seen = () => document.visibilityState === "visible" && go();
      addEventListener("online", go);
      document.addEventListener("visibilitychange", seen);
      return () => {
        if (idle !== undefined) cancelIdleCallback(idle);
        clearTimeout(later);
        removeEventListener("online", go);
        document.removeEventListener("visibilitychange", seen);
      };
    },
    shell: os,
    db,
    chat: createChatRuns(sinks.chat, () => Date.now()),
    draft: {
      put(next) {
        draft = next;
      },
      take() {
        const got = draft;
        draft = null;
        return got;
      },
    },
    report: {
      put(file) {
        held = file;
      },
      take() {
        const file = held;
        held = null;
        return file;
      },
    },
    channel: () => (typeof BroadcastChannel === "undefined" ? null : (new BroadcastChannel(`health:${DEVICE_SLOT}`) as Channel)),
    keys,
    account,
    link: linkFlow({ account, net: backend, log: links }),
    linkRecords: {
      async list() {
        const a = await account.get(false);
        return a ? links.list(a.id) : { ok: true, entries: [] };
      },
    },
    async forgetAccount() {
      for (const k of ["registered", "seca-idp", "seca-ticket"]) await own.set(k, undefined);
      await seca.forget();
      await fd.forget();
      await dynamo.forget();
      await room.forget();
    },
    inbox: {
      pollOnce: () => lock("health:job:inbox", () => inbox.pollOnce()),
      state: () => inbox.state(),
      subscribe: (fn) => inbox.subscribe(fn),
    },
    lock,
    seca,
    fd,
    bike,
    dynamo,
    room,
    bikeLive: (device, on) => openLive(backend, device, on),
    dynamoLive: (device, on) => openDynamoLive(backend, device, on),
    canRegister: backend.base !== "",
    receiving: backend.base !== "" && (v02Config()?.labKeys?.length ?? 0) > 0,
    now: () => Date.now(),
    qr: async (text) => String(await qr(text)),
    scan: (title, hint, onCode) => sinks.scan.set({ title, hint, onCode }),
    closeScan: () => sinks.scan.set(null),
    apple: sinks.apple,
    blockPinch() {
      const stop = (e: Event) => e.preventDefault();
      document.addEventListener("gesturestart", stop, { passive: false });
      return () => document.removeEventListener("gesturestart", stop);
    },
    visible: () => document.visibilityState !== "hidden",
    onVisible(fn) {
      const h = () => document.visibilityState === "visible" && fn();
      document.addEventListener("visibilitychange", h);
      return () => document.removeEventListener("visibilitychange", h);
    },
    online: () => navigator.onLine !== false,
    onOnline(fn) {
      addEventListener("online", fn);
      addEventListener("offline", fn);
      return () => {
        removeEventListener("online", fn);
        removeEventListener("offline", fn);
      };
    },
    onPageShow(fn) {
      addEventListener("pageshow", fn);
      document.addEventListener("resume", fn);
      return () => {
        removeEventListener("pageshow", fn);
        document.removeEventListener("resume", fn);
      };
    },
    onPageHide(fn) {
      addEventListener("pagehide", fn);
      document.addEventListener("freeze", fn);
      return () => {
        removeEventListener("pagehide", fn);
        document.removeEventListener("freeze", fn);
      };
    },
    devicePrefix: publicUrl("/health/d/"),
    chatOpen: { session: null },
    ai: createAiService({ client: createAiClient(), scratch: own, db: db.rpc, now: () => Date.now(), shared: sharedLimit }),
    whoop: { ...whoop, disconnect: () => sync.stopWhoop() },
    whoopRedirect,
    oura,
    ouraRedirect,
    withings,
    withingsRedirect,
    polar,
    polarRedirect,
    wahoo,
    wahooRedirect,
    profile,
    sync,
    lan,
    onLanSynced(fn) {
      lanSynced.add(fn);
      return () => lanSynced.delete(fn);
    },
    runLan: () =>
      runLan({
        lan,
        ready: () => db.status().state === "ready" && db.leading(),
        onReady: (fn) => db.subscribe(fn),
        visible: () => document.visibilityState !== "hidden",
        onVisibility(fn) {
          document.addEventListener("visibilitychange", fn);
          return () => document.removeEventListener("visibilitychange", fn);
        },
        locks: typeof navigator !== "undefined" ? navigator.locks : undefined,
      }),
    takeQuery() {
      const q = new URLSearchParams(location.search);
      history.replaceState(history.state, "", location.pathname);
      return q;
    },
    takeHash() {
      const h = location.hash;
      if (h) history.replaceState(history.state, "", location.pathname + location.search);
      return h;
    },
    libLink: (() => {
      let held: string | null = null;
      return {
        put(id: string) {
          held = id;
        },
        take() {
          const id = held;
          held = null;
          return id;
        },
      };
    })(),
    leave: (url) => location.assign(url),
    copy: async (text) => !!(await writeClip(text)),
    reportTerms: reportTerms(),
    shareFile(file) {
      if (typeof navigator.share !== "function" || !navigator.canShare?.({ files: [file] })) return Promise.resolve("unsupported");
      return navigator.share({ files: [file], title: file.name }).then(
        () => "shared" as const,
        (e: unknown) => ((e as { name?: string })?.name === "AbortError" ? ("cancelled" as const) : ("failed" as const)),
      );
    },
    wipe: () =>
      wipe({
        channel: wipeChannel(),
        stopLan: () => lan.stop("stopped"),
        closeDb: () => db.close(),
        clearDbs: clearOpfsHealth,
        clearStore: async () => {
          if (!model.clear) throw new Error("this store can't be cleared");
          await model.clear();
        },
      }),
    onWipe(fn) {
      wipeChannel();
      wipeHeard.add(fn);
      return () => wipeHeard.delete(fn);
    },
    reload: () => location.reload(),
    keepOpen: () => {
      const stay = (e: BeforeUnloadEvent) => e.preventDefault();
      addEventListener("beforeunload", stay);
      return () => removeEventListener("beforeunload", stay);
    },
    save(name, blob) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
  };
}
