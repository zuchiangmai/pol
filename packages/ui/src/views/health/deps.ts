/* 界面用到的外部东西，一处汇总：界面（app.tsx 和各页）只认这个形状，测试里换成假的，不起 Worker、不联网。
   createDeps 是真实的接线，只在 view.tsx 里用，所以 jsdom 测试不会 import 到它。 */
// In pol the wiring is made from the shell's `os` and the app's `api` (page.tsx): the box is the health space's
// secret (lib/box.ts), the scratch is the health space (scratch.ts), and a database V0.2 made on this origin is
// opened with what V0.2 left here (lib/former.ts). The public key goes out only in the person's code (pol-keys.ts),
// results come in as records (record-inbox.ts), and what V0.2 asked of its lab backend goes to lib/net.ts.
import type { HealthApi } from "@pol/app-kit/views/health";
import { createDbClient, type DbClient } from "./db/client.ts";
import { boxOf, either } from "./lib/box.ts";
import { type Former, FormerError, type FormerSource, openExisting, originSource } from "./lib/former.ts";
import type { Inbox } from "./lib/health/inbox.ts";
import { cacheStore, modelsCached } from "./lib/health/ocr/models.ts";
import type { HealthOs } from "./lib/health/os.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { createWhoop, type Whoop } from "./lib/health/whoop/sync.ts";
import { modelBase, net, offers, type Service } from "./lib/net.ts";
import { createOcrClient, type OcrClient } from "./ocr-client.ts";
import { polKeyStore } from "./pol-keys.ts";
import { createProfile, type ProfileStore } from "./profile.ts";
import { recordInbox } from "./record-inbox.ts";
import { spaceScratch } from "./scratch.ts";
import { createSecaSelf, type SecaSelf } from "./seca-self-flow.ts";

export type ViewOs = HealthOs & {
  go(path: string): void;
  toast(text: string, bad?: boolean): void;
};

export interface Deps {
  os: ViewOs;
  db: Pick<DbClient, "rpc" | "status" | "subscribe" | "open" | "close" | "longOp" | "onProgress">;
  keys: Pick<KeyStore, "registeredPk" | "register" | "post" | "identityCode" | "drops">;
  inbox: Pick<Inbox, "pollOnce" | "state" | "subscribe">;
  /** seca mBCA Pro 自助检测（/health/s/<设备>） */
  seca: SecaSelf;
  /** 有后端地址：能登记公钥、拿自助短码 */
  canRegister: boolean;
  /** 有检测室公钥清单：收件循环才会发请求（协议 0）。没有就不起轮询、不显示收件进度 */
  receiving: boolean;
  /** pol: which of V0.2's services the host offers (lib/net.ts offers). What needs one that is not offered is not shown:
      lab, the device codes (检测室, self-service, seca); whoop, WHOOP; models, the lab-report reader (化验单拍照) */
  offers: Readonly<Record<Service, boolean>>;
  now(): number;
  /** 文字 → 二维码 SVG */
  qr(text: string): Promise<string>;
  /** 开扫码纸；onCode 返回 true 收下，返回字符串显示为错误 */
  scan(title: string, hint: string, onCode: (code: string) => true | string | Promise<true | string>): void;
  /** 设备码的网址前缀（publicUrl("/health/d/")） */
  devicePrefix: string;
  /** 把一个文件交给浏览器保存 */
  save(name: string, blob: Blob): void;
  /** 化验单拍照：识别在 worker 里；模型从后端取（ocrBase 空就是没配置） */
  ocr: OcrClient;
  ocrBase: string;
  /** 识别模型已经下载过了吗（没下载过要先问用户） */
  ocrCached(): Promise<boolean>;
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
  /** 个人资料：出生年月、性别（个人档案里改），种族（只在 seca 页问）（profile.ts） */
  profile: ProfileStore;
  /** 用系统分享面板发一个文件。必须在用户点击的当下调（iPhone）；不支持分享文件返回 unsupported，用户取消返回 cancelled */
  shareFile(file: File): Promise<"shared" | "cancelled" | "unsupported" | "failed">;
}

/** What the database is opened with: who it belongs to (its directory and lock), and the box and scratch its key is under. */
export interface DbOwner {
  uid: string;
  os: Pick<HealthOs, "me" | "scratch" | "box">;
}

/**
 * Who the database belongs to. A database made under V0.3 goes by the person's DID, its key sealed with the health
 * space's secret. When there is none and V0.2 left one on this origin, it is that one, as V0.2 left it: its
 * directory and lock go by V0.2's identity id, and its key opens with V0.2's box. When V0.2's cannot be opened, the
 * database fails with "key" rather than a fresh, empty one being made in its place.
 */
export async function dbOwner(
  me: string,
  name: string,
  scratch: HealthOs["scratch"],
  box: HealthOs["box"],
  ours: boolean,
  former: Former | FormerError | undefined,
): Promise<DbOwner> {
  if (ours || former === undefined) return { uid: me, os: { me: () => ({ id: me, name }), scratch, box } };
  if (former instanceof FormerError) {
    const failing = {
      get: async (k: string) => {
        if (k === "dbkey") throw former;
        return scratch.get(k);
      },
      set: (k: string, v: unknown) => scratch.set(k, v),
    };
    return { uid: me, os: { me: () => ({ id: me, name }), scratch: failing, box } };
  }
  return { uid: former.id, os: { me: () => ({ id: former.id, name }), scratch, box } };
}

export async function createDeps(
  shell: Pick<ViewOs, "go" | "toast"> & { me(): { id: string; name: string } },
  api: HealthApi,
  source: FormerSource = originSource(),
): Promise<Deps> {
  const [{ qr, scan, writeClip }, { publicUrl }] = await Promise.all([import("../../v02/lib/ui.js"), import("../../v02/lib/address.js")]);
  const me = api.me ?? "";
  const { name } = shell.me();
  const space = spaceScratch(api.scratch);
  const ours = (await space.get("dbkey")) !== undefined;
  let former: Former | FormerError | undefined;
  if (me && !ours) {
    try {
      former = await openExisting(source, await api.former());
    } catch (e) {
      former = e instanceof FormerError ? e : new FormerError(String(e));
    }
  }
  const legacy = former instanceof FormerError ? undefined : former;
  const box = legacy ? either(boxOf(api.secret), legacy.box) : boxOf(api.secret);
  const scratch: HealthOs["scratch"] = legacy ? space.over(legacy.scratch) : space;
  const os: ViewOs = {
    me: () => ({ id: me, name }),
    didOf: async () => null,
    detach: (type, body) => api.detach(type, body ?? {}),
    box,
    scratch,
    go: (path) => shell.go(path),
    toast: (text, bad) => shell.toast(text, bad),
  };
  const owner = await dbOwner(me, name, scratch, box, ours, former);
  const keys = polKeyStore(os);
  const db = createDbClient({ os: owner.os });
  const ingest = async (doc: Record<string, unknown>) => ((await db.rpc.ingest({ doc })).outcome === "seen" ? ("seen" as const) : ("saved" as const));
  const inbox = recordInbox({ api, keys, ingest });
  const whoopRedirect = publicUrl("/health/whoop");
  const whoop = createWhoop({
    scratch,
    box,
    net,
    importRows: (userId, rows) => db.rpc.importWhoop({ userId, rows }),
    redirect: whoopRedirect,
    now: () => Date.now(),
    tz: () => -new Date().getTimezoneOffset(),
  });
  const seca = createSecaSelf({ scratch, keys, net, ingest, me: () => me, now: () => Date.now() });
  return {
    os,
    db,
    keys,
    inbox,
    seca,
    /* pol: the code needs only the person's DID and a key made here; results come in as records */
    canRegister: me !== "",
    receiving: me !== "",
    offers: { lab: offers("lab"), whoop: offers("whoop"), models: offers("models") },
    now: () => Date.now(),
    qr: async (text) => String(await qr(text)),
    scan: (title, hint, onCode) => void scan(os, title, hint, onCode),
    devicePrefix: publicUrl("/health/d/"),
    ocr: createOcrClient(),
    ocrBase: modelBase(),
    ocrCached: () => (typeof caches === "undefined" ? Promise.resolve(false) : modelsCached(cacheStore())),
    whoop,
    whoopRedirect,
    profile: createProfile({ scratch, box, changed: () => seca.forget() }),
    takeQuery() {
      const q = new URLSearchParams(location.search);
      history.replaceState(history.state, "", location.pathname);
      return q;
    },
    leave: (url) => location.assign(url),
    copy: async (text) => !!(await writeClip(text)),
    shareFile(file) {
      if (typeof navigator.share !== "function" || !navigator.canShare?.({ files: [file] })) return Promise.resolve("unsupported");
      return navigator.share({ files: [file], title: file.name }).then(
        () => "shared" as const,
        (e: unknown) => ((e as { name?: string })?.name === "AbortError" ? ("cancelled" as const) : ("failed" as const)),
      );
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
