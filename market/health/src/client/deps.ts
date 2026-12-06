import type { Cell } from "@pol/app-kit";
import { qr } from "@pol/qr";
import type { HealthModel } from "../model.ts";
import { accountKeyStore } from "./account-keys.ts";
import { createAiClient } from "./ai-client.ts";
import { type AiService, createAiService } from "./ai-flow.ts";
import type { AppleState } from "./apple-state.ts";
import { type BackupNotes, backupNotes } from "./backup-reminder.ts";
import { type BikeSelf, createBikeSelf, type LiveHandlers, openLive } from "./bike-flow.ts";
import { type ChatRun, type ChatRuns, createChatRuns } from "./chat-run.ts";
import { COUNT_HOSTS, COUNT_LIVE, type Counter, createCounter, platformOf } from "./count.ts";
import { createDbClient, type DbClient } from "./db/client.ts";
import type { Channel } from "./db/handoff.ts";
import { createFdSelf, type FdSelf } from "./fd-self-flow.ts";
import { createAccount, type HealthAccount, partitioned } from "./lib/account.ts";
import { sharedLimit } from "./lib/ai/shared-limit.ts";
import { boxOf } from "./lib/box.ts";
import { writeClip } from "./lib/clip.ts";
import { createInbox, type Inbox } from "./lib/health/inbox.ts";
import type { HealthOs } from "./lib/health/os.ts";
import type { Net } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { browserRtc, relayOf, runLan } from "./lib/health/sync/browser.ts";
import { createSessionHost } from "./lib/health/sync/host.ts";
import { createLan, type Lan } from "./lib/health/sync/lan.ts";
import { webName } from "./lib/health/sync/names.ts";
import { createWhoop, type Whoop } from "./lib/health/whoop/sync.ts";
import { backendNet, v02Config } from "./lib/net.ts";
import { publicUrl } from "./lib/site.ts";
import { type LinkFlow, linkFlow } from "./link-flow.ts";
import { createLinkLog, type Listed } from "./link-log.ts";
import { createProfile, type ProfileStore } from "./profile.ts";
import { type ReportTerms, reportTerms } from "./report-terms.ts";
import type { ScanAsk } from "./scan-sheet.tsx";
import { spaceScratch } from "./scratch.ts";
import { createSecaSelf, type SecaSelf } from "./seca-self-flow.ts";
import { createSyncStore, type SyncStore } from "./sync-store.ts";
import { VERSION } from "./version.ts";
import { clearOpfsHealth, isWipeMsg, type WipeMsg, type WipeResult, wipe } from "./wipe.ts";

/** What the page asks of the shell: moving to an address, saying a line; with the health space's own members. */
export type HealthShell = HealthOs & {
  go(path: string): void;
  toast(text: string, bad?: boolean): void;
};

export interface Deps {
  shell: HealthShell;
  db: Pick<DbClient, "rpc" | "status" | "subscribe" | "open" | "close" | "longOp" | "onProgress" | "pin" | "working" | "yieldTo">;
  /** 和同一网址别的标签页说话（db/handoff.ts 让库用）；没有 BroadcastChannel 时 null */
  channel(): Channel | null;
  keys: Pick<KeyStore, "registeredPk" | "register" | "post" | "identityCode" | "drops">;
  /** The person's health account on this device (lib/account.ts): made on first use, handed over by a link */
  account: HealthAccount;
  /** Linking another device to this account (link-flow.ts, protocol 3.5) */
  link: LinkFlow;
  /** This device's record of the links made with the account it has now (link-log.ts); read only */
  linkRecords: { list(): Promise<Listed> };
  /** Forgets what was bound to the account this device had (its registration, seca's profile and ticket), after a link replaced it */
  forgetAccount(): Promise<void>;
  inbox: Pick<Inbox, "pollOnce" | "state" | "subscribe">;
  /** The assistant's turn that runs (chat-run.ts), kept here so it goes on while the person is on another page */
  chat: ChatRuns;
  /** A report the person picked on another page, held until the assistant takes it to read */
  report: { put(file: File): void; take(): File | null };
  /** pol: when the person last asked for a new conversation on this device; the assistant tab resumes only a conversation used since */
  chatNew: { at(): Promise<number>; mark(): Promise<void> };
  /** seca mBCA Pro 自助检测（/health/s/<设备>） */
  seca: SecaSelf;
  /** pol: ForceDecks self-service (/health/s/<device> when the backend says it's a forcedecks one) */
  fd: FdSelf;
  /** pol: a power bike test (/health/s/<device> when the backend says it's a bike) */
  bike: BikeSelf;
  /** pol: listens to a bike's public stream; returns the stop */
  bikeLive(device: string, on: LiveHandlers): () => void;
  /** 有后端地址：能登记公钥、拿自助短码 */
  canRegister: boolean;
  /** 有检测室公钥清单：收件循环才会发请求（协议 0）。没有就不起轮询、不显示收件进度 */
  receiving: boolean;
  now(): number;
  /** 文字 → 二维码 SVG */
  qr(text: string): Promise<string>;
  /** 开扫码纸；onCode 返回 true 收下，返回字符串显示为错误 */
  scan(title: string, hint: string, onCode: (code: string) => true | string | Promise<true | string>): void;
  /** 收起开着的那张扫码纸（scan-sheet.tsx 由页面画，开着的是 hooks 的 scan） */
  closeScan(): void;
  /** The Apple Health import's state, kept with the wiring (apple-state.ts): what the 更多 row shows */
  apple: Pick<Cell<AppleState>, "getSnapshot" | "set">;
  /** Keeps the page from following a two-finger zoom on old iOS Safari (its gesture events) while it is open; gives the way to stop */
  blockPinch(): () => void;
  /** Whether the page is seen now, and word when it is seen again */
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  /** Word when the page is shown again from the browser's back-forward cache (the WHOOP sign-in returning) */
  onPageShow(fn: () => void): () => void;
  /** pol: Word when the page is left, goes into the browser's back-forward cache, or is frozen in the background */
  onPageHide(fn: () => void): () => void;
  /** 设备码的网址前缀（publicUrl("/health/d/")） */
  devicePrefix: string;
  /** 把一个文件交给浏览器保存 */
  save(name: string, blob: Blob): void;
  /** Private AI (Phala): this device's switches, the synced key, verified and end-to-end encrypted calls */
  ai: AiService;
  /** WHOOP（用户自备开发者应用，经后端的 Whoop 中转） */
  whoop: Whoop;
  /** Whoop 授权完跳回来的地址（publicUrl("/health/whoop")），用户要把它登记进自己的 Whoop 应用 */
  whoopRedirect: string;
  /** 取出地址栏的查询串并从地址栏拿掉（Whoop 跳回来时带的 code、state 不留在历史里） */
  takeQuery(): URLSearchParams;
  /** 整页跳到别的网站（Whoop 授权页） */
  leave(url: string): void;
  /** 复制文字，成功返回 true */
  copy(text: string): Promise<boolean>;
  /** The international names of a report's rows, for the report card in chat */
  reportTerms: ReportTerms;
  /** 个人资料：出生年月、性别（个人档案里改），种族（只在 seca 页问）（profile.ts） */
  profile: ProfileStore;
  /** pol: what LAN sync keeps on this device: its id, the sync state, the stamped settings (sync-store.ts) */
  sync: SyncStore;
  /** pol: LAN sync with this person's other devices (lib/health/sync/lan.ts) */
  lan: Lan;
  /** pol: runs LAN sync while the database is open, the page visible and this tab holds the lock; returns a stop */
  runLan(): () => void;
  /** pol: a LAN sync session brought something: the page reads the database again */
  onLanSynced(fn: () => void): () => void;
  /** 用系统分享面板发一个文件。必须在用户点击的当下调（iPhone）；不支持分享文件返回 unsupported，用户取消返回 cancelled */
  shareFile(file: File): Promise<"shared" | "cancelled" | "unsupported" | "failed">;
  /** What this device keeps about its backups, for the reminder to back up (backup-reminder.ts) */
  backups: BackupNotes;
  /** pol: 「清空数据」 (wipe.ts): deletes everything Health keeps on this device; the page then loads again */
  wipe(): Promise<WipeResult>;
  /** pol: word from another tab that it is clearing this device's data (wipe.ts) */
  onWipe(fn: (m: WipeMsg) => void): () => void;
  /** Loads the page again */
  reload(): void;
  /** pol: anonymous counting of devices in use (count.ts); sends nothing but on the production page */
  count: Counter;
  /** pol: checks in once the page is idle, and again when it comes back online or into view; returns the stop */
  runCount(): () => void;
}

function lanName(): string {
  const n = typeof navigator !== "undefined" ? navigator : undefined;
  const brands = (n as { userAgentData?: { brands?: { brand: string }[] } } | undefined)?.userAgentData?.brands;
  return webName(n?.userAgent ?? "", brands);
}

const DEVICE_SLOT = "device";
const K_CHAT_NEW = "chat-new";

/** Deletes the cache where earlier versions kept the on-device reading models (about 157 MB); nothing reads it now. */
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
  const db = createDbClient({ os });
  const ingest = async (doc: Record<string, unknown>) =>
    (await db.rpc.ingest({ doc })).outcome === "seen" ? ("seen" as const) : ("saved" as const);
  const uids = async (): Promise<string[]> => {
    const a = await account.get(false);
    return a ? [a.id] : [];
  };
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
  });
  const profile = createProfile({
    scratch,
    box,
    changed: async () => {
      await seca.forget();
      await fd.forget();
      await bike.forget();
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
  let held: File | null = null;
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
  return {
    count,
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
    },
    inbox,
    seca,
    fd,
    bike,
    bikeLive: (device, on) => openLive(backend, device, on),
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
    onPageShow(fn) {
      addEventListener("pageshow", fn);
      return () => removeEventListener("pageshow", fn);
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
    chatNew: {
      at: async () => Number(await own.get(K_CHAT_NEW).catch(() => 0)) || 0,
      mark: async () => void (await own.set(K_CHAT_NEW, Date.now())),
    },
    ai: createAiService({ client: createAiClient(), scratch: own, db: db.rpc, now: () => Date.now(), shared: sharedLimit }),
    whoop: { ...whoop, disconnect: () => sync.stopWhoop() },
    whoopRedirect,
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
        ready: () => db.status().state === "ready",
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
    save(name, blob) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    },
  };
}
