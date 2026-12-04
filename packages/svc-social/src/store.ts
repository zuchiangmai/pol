import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SOCIAL_PLATFORMS, type SocialPlatform } from "@pol/contract/svc/social";
import { StateFile, SvcFailure, writeAtomic } from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";

export interface SocialAccount {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
}

export interface SocialCred {
  readonly token: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
  readonly graph?: "instagram" | "facebook";
  readonly secret?: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly holder?: string;
  readonly account: SocialAccount;
  readonly at: number;
  readonly broken: boolean;
}

export interface SocialMediaIn {
  readonly cid: string;
  readonly mime: string;
  readonly alt?: string;
}

export interface SocialPostIn {
  readonly text: string;
  readonly media?: readonly SocialMediaIn[];
}

export interface SentItem {
  readonly id: string;
  readonly url: string;
}

export interface ScheduledJob {
  readonly id: string;
  readonly platform: SocialPlatform;
  /** Who queued it: quotas count against them, and they read it back. */
  readonly by: string;
  /** Whose account sends it: `by`, or the city. A job queued before accounts had holders has none, and means `by`. */
  readonly holder?: string;
  /** The platform's id of the account that sends it. A job queued before a holder could keep several has none. */
  readonly account?: string;
  readonly handle?: string;
  readonly runAt: number;
  readonly posts: readonly SocialPostIn[];
  readonly channel?: string;
  readonly caption?: string;
  readonly preview: string;
  /** `partial`: a thread stopped midway, and `items` holds what went out; it is never sent again by the host. */
  readonly status: "queued" | "sent" | "partial" | "failed";
  /** Every post that went out, in order. */
  readonly items?: readonly SentItem[];
  readonly url?: string;
  readonly error?: string;
  /** How many times the host has tried. */
  readonly attempts?: number;
  /** When the host tries a job again that failed in a way worth another try; until then it stays `queued`. */
  readonly retryAt?: number;
  readonly createdAt: number;
}

/** The holder a job's account belongs to. */
export const holderOf = (job: ScheduledJob): string => job.holder ?? job.by;

/** One stored account credential with its platform and holder DID. */
export interface AccountCredEntry {
  readonly platform: SocialPlatform;
  readonly holder: string;
  readonly cred: SocialCred;
}

export interface AccountCredStore {
  /** A holder's accounts on a platform, the one connected first leading. */
  list(platform: SocialPlatform, holder: string): SocialCred[];
  /** Every stored account across holders for one platform, or for all platforms when omitted. */
  listAll(platform?: SocialPlatform): AccountCredEntry[];
  read(platform: SocialPlatform, holder: string, account: string): SocialCred | undefined;
  /** Keeps `cred` under its own account id: connecting the same account again replaces it, another one is added. */
  write(platform: SocialPlatform, holder: string, cred: SocialCred): void;
  remove(platform: SocialPlatform, holder: string, account: string): void;
}

const safeName = (raw: string): string => raw.replace(/[^A-Za-z0-9._-]/g, "_");

function readCred(file: string): SocialCred | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as SocialCred;
  } catch {
    return undefined;
  }
}

/**
 * Stores each account's credentials at `<root>/social/<city>/<platform>/<holder>/<account>.json`, mode 0600.
 * A file `<platform>/<holder>.json` is what 0.1.2 and earlier kept, one account for each resident: it is moved
 * to its place under the holder the first time that holder's accounts are read.
 */
export function fileAccountCreds(root: string, city: string): AccountCredStore {
  const base = join(root, "social", safeName(city));
  const dirOf = (platform: SocialPlatform, holder: string): string => join(base, platform, safeName(holder));
  const pathOf = (platform: SocialPlatform, holder: string, account: string): string =>
    join(dirOf(platform, holder), `${safeName(account)}.json`);

  const put = (platform: SocialPlatform, holder: string, cred: SocialCred): void => {
    const dir = dirOf(platform, holder);
    const file = pathOf(platform, holder, cred.account.id);
    const stamped: SocialCred = cred.holder === holder ? cred : { ...cred, holder };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeAtomic(file, `${JSON.stringify(stamped)}\n`, { mode: 0o600 });
  };

  const adopt = (platform: SocialPlatform, holder: string): void => {
    const old = join(base, platform, `${safeName(holder)}.json`);
    if (!existsSync(old)) return;
    const cred = readCred(old);
    if (cred?.account?.id) put(platform, holder, cred);
    rmSync(old, { force: true });
  };

  return {
    list(platform, holder) {
      adopt(platform, holder);
      const dir = dirOf(platform, holder);
      if (!existsSync(dir)) return [];
      const out: SocialCred[] = [];
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const cred = readCred(join(dir, name));
        if (!cred?.account?.id) continue;
        if (cred.holder !== holder) put(platform, holder, cred);
        out.push(cred.holder === holder ? cred : { ...cred, holder });
      }
      return out.sort((a, b) => a.at - b.at || (a.account.id < b.account.id ? -1 : 1));
    },
    listAll(platform) {
      const platforms = platform ? [platform] : SOCIAL_PLATFORMS;
      const out: AccountCredEntry[] = [];
      for (const pl of platforms) {
        const plDir = join(base, pl);
        if (!existsSync(plDir)) continue;
        for (const entry of readdirSync(plDir)) {
          const full = join(plDir, entry);
          let st: ReturnType<typeof statSync>;
          try {
            st = statSync(full);
          } catch {
            continue;
          }
          if (!st.isDirectory()) continue;
          for (const name of readdirSync(full)) {
            if (!name.endsWith(".json")) continue;
            const cred = readCred(join(full, name));
            if (cred?.account?.id && cred.holder) {
              out.push({ platform: pl, holder: cred.holder, cred });
            }
          }
        }
      }
      return out.sort(
        (a, b) =>
          a.platform.localeCompare(b.platform) ||
          a.holder.localeCompare(b.holder) ||
          a.cred.at - b.cred.at ||
          a.cred.account.id.localeCompare(b.cred.account.id),
      );
    },
    read(platform, holder, account) {
      adopt(platform, holder);
      const file = pathOf(platform, holder, account);
      const cred = existsSync(file) ? readCred(file) : undefined;
      if (!cred) return undefined;
      if (cred.holder !== holder && cred.account?.id) put(platform, holder, cred);
      return cred.holder === holder ? cred : { ...cred, holder };
    },
    write(platform, holder, cred) {
      adopt(platform, holder);
      put(platform, holder, cred);
    },
    remove(platform, holder, account) {
      adopt(platform, holder);
      rmSync(pathOf(platform, holder, account), { force: true });
    },
  };
}

/**
 * Marks an account as needing a new sign-in, on the credential stored now: only while it still holds the token that
 * failed. A token refreshed or signed in again since is newer, and is never overwritten with the one that failed.
 */
export function markBroken(creds: AccountCredStore, platform: SocialPlatform, holder: string, failed: SocialCred): void {
  const held = creds.read(platform, holder, failed.account.id);
  if (!held || held.token !== failed.token || held.broken) return;
  creds.write(platform, holder, { ...held, broken: true });
}

export interface QueueStore {
  list(platform: SocialPlatform, by: string): ScheduledJob[];
  countQueued(platform: SocialPlatform, by: string): number;
  /** Keeps `job` in place of the one with its platform, asker, id and account. */
  upsert(job: ScheduledJob): void;
  /** Takes a waiting job off the queue: the one for `account` (and optional `holder`), or with no account named, every one of that id. */
  cancel(platform: SocialPlatform, by: string, id: string, account?: string, holder?: string): void;
  /** Takes off every waiting job an account was to send, whoever queued it. */
  cancelAccount(platform: SocialPlatform, holder: string, account: string): void;
  due(now: number): ScheduledJob[];
  referencedMedia(): Set<string>;
}

/** How many jobs one asker may have waiting at a time. */
export const QUEUED_PER_ASKER = 100;

/** How many finished jobs the host keeps for one asker, the newest first. */
export const DONE_PER_ASKER = 2 * QUEUED_PER_ASKER;

function isJob(v: unknown): v is ScheduledJob {
  if (typeof v !== "object" || v === null) return false;
  const j = v as Record<string, unknown>;
  return (
    typeof j.id === "string" &&
    typeof j.platform === "string" &&
    typeof j.by === "string" &&
    typeof j.runAt === "number" &&
    typeof j.status === "string" &&
    Array.isArray(j.posts)
  );
}

/**
 * Persistent scheduled-job queue for a city, stored at `<root>/social/<city>/queue.json`, mode 0600, written whole
 * and at once with the one before kept as a backup (svc-kit StateFile). A queue file that cannot be read is moved
 * aside and its backup read; with no good backup the queue answers `busy` and nothing is written over the file,
 * rather than starting empty and losing every scheduled post.
 */
export function fileQueueStore(root: string, city: string, warn?: (message: string) => void): QueueStore {
  const dir = join(root, "social", safeName(city));
  const file = new StateFile<ScheduledJob[]>(join(dir, "queue.json"), {
    read: (v) => (Array.isArray(v) && v.every(isJob) ? v : undefined),
    empty: () => [],
    ...(warn ? { warn } : {}),
  });
  const load = (): ScheduledJob[] => file.load();

  const save = (next: ScheduledJob[]): void => {
    const queued = next.filter((j) => j.status === "queued");
    const kept = new Map<string, number>();
    const done = next
      .filter((j) => j.status !== "queued")
      .sort((a, b) => b.runAt - a.runAt)
      .filter((j) => {
        const n = (kept.get(j.by) ?? 0) + 1;
        kept.set(j.by, n);
        return n <= DONE_PER_ASKER;
      });
    file.save([...queued, ...done]);
  };

  const same = (a: ScheduledJob, b: ScheduledJob): boolean =>
    a.platform === b.platform && a.by === b.by && a.id === b.id && (a.account ?? "") === (b.account ?? "") && holderOf(a) === holderOf(b);

  return {
    list(platform, by) {
      return load()
        .filter((j) => j.platform === platform && j.by === by)
        .sort((a, b) => a.runAt - b.runAt);
    },
    countQueued(platform, by) {
      return load().filter((j) => j.platform === platform && j.by === by && j.status === "queued").length;
    },
    upsert(job) {
      save([...load().filter((j) => !same(j, job)), job]);
    },
    cancel(platform, by, id, account, holder) {
      save(
        load().filter(
          (j) =>
            !(
              j.platform === platform &&
              j.by === by &&
              j.id === id &&
              j.status === "queued" &&
              (account === undefined || (j.account ?? "") === account) &&
              (holder === undefined || holderOf(j) === holder)
            ),
        ),
      );
    },
    cancelAccount(platform, holder, account) {
      save(
        load().filter(
          (j) =>
            !(
              j.platform === platform &&
              holderOf(j) === holder &&
              j.status === "queued" &&
              (j.account === undefined || j.account === account)
            ),
        ),
      );
    },
    due(now) {
      return load()
        .filter((j) => j.status === "queued" && (j.retryAt ?? j.runAt) <= now)
        .sort((a, b) => a.runAt - b.runAt);
    },
    referencedMedia() {
      const refs = new Set<string>();
      for (const job of load()) {
        if (job.status !== "queued") continue;
        for (const post of job.posts) {
          for (const m of post.media ?? []) refs.add(m.cid);
        }
      }
      return refs;
    },
  };
}

/** Maximum image size accepted for staged social publishing uploads (5 MiB). */
export const MAX_SOCIAL_MEDIA_BYTES = 5 * 1024 * 1024;

/** Maximum short video size accepted for staged social publishing uploads (50 MiB). */
export const MAX_SOCIAL_VIDEO_BYTES = 50 * 1024 * 1024;

/** Maximum byte size per chunk when uploading large media over `zu-svc` (4 MiB). */
export const MAX_SOCIAL_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

const ISO_VIDEO_ATOMS: ReadonlySet<string> = new Set(["ftyp", "moov", "mdat", "wide", "free", "skip", "pnot", "pict", "uuid", "styp"]);

function isSupportedImageBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  if (bytes.byteLength >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true;
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  return false;
}

/** Whether `bytes` begins with an ISO BMFF / QuickTime container box header (`mp4` / `mov`). */
export function isIsoVideoBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const atom = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
  return ISO_VIDEO_ATOMS.has(atom);
}

/** Whether `bytes` is a QuickTime `ftypqt  ` container rather than standard MP4. */
export function isQuickTimeBytes(bytes: Uint8Array): boolean {
  if (!isIsoVideoBytes(bytes) || bytes.byteLength < 12) return false;
  const atom = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0);
  const brand = String.fromCharCode(bytes[8] ?? 0, bytes[9] ?? 0, bytes[10] ?? 0, bytes[11] ?? 0);
  return atom === "ftyp" && brand === "qt  ";
}

function validateStagedMedia(bytes: Uint8Array, mime: string): void {
  const cleanMime = mime.trim().toLowerCase();
  if (cleanMime.startsWith("video/")) {
    if ((cleanMime !== "video/mp4" && cleanMime !== "video/quicktime") || !isIsoVideoBytes(bytes)) {
      throw new SvcFailure("bad", "video must be a valid MP4 or MOV file");
    }
    if (bytes.byteLength > MAX_SOCIAL_VIDEO_BYTES) {
      throw new SvcFailure("big", "social media video exceeds 50 MB limit");
    }
    return;
  }
  if (!/^image\/(jpeg|png|webp|gif)$/.test(cleanMime) || !isSupportedImageBytes(bytes)) {
    throw new SvcFailure("bad", "media must be a valid JPEG, PNG, WebP, GIF image, or MP4/MOV video");
  }
  if (bytes.byteLength > MAX_SOCIAL_MEDIA_BYTES) {
    throw new SvcFailure("big", "social media image exceeds 5 MB limit");
  }
}

/** Input for one chunk of a multi-part staged media upload. */
export interface SocialMediaChunkIn {
  readonly uploadId: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly offset: number;
  readonly total: number;
  readonly done: boolean;
  readonly now?: number;
}

/** Content-addressed staging store for unpublished social media blobs under `<root>/social/<city>/media/`. */
export interface SocialMediaStore {
  put(bytes: Uint8Array, mime: string, now?: number): string;
  putChunk(input: SocialMediaChunkIn): string;
  read(cidText: string): Uint8Array | undefined;
  sweep(referenced: ReadonlySet<string>, before: number): void;
}

/** Keeps staged social media blobs at `<root>/social/<city>/media/<cid>`, mode 0600. */
export function fileSocialMedia(root: string, city: string): SocialMediaStore {
  const dir = join(root, "social", safeName(city), "media");
  const partsDir = join(dir, "_parts");
  const saveComplete = (bytes: Uint8Array, mime: string, now: number): string => {
    validateStagedMedia(bytes, mime);
    const cid = Cid.of(RAW, bytes).toString();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, cid);
    writeFileSync(file, bytes, { mode: 0o600 });
    chmodSync(file, 0o600);
    const sec = now / 1000;
    utimesSync(file, sec, sec);
    return cid;
  };
  return {
    put(bytes, mime, now = Date.now()) {
      return saveComplete(bytes, mime, now);
    },
    putChunk({ uploadId, bytes, mime, offset, total, done, now = Date.now() }) {
      const cleanId = uploadId.trim();
      if (!/^[A-Za-z0-9._-]{4,96}$/.test(cleanId)) throw new SvcFailure("bad", "invalid media uploadId");
      const cleanMime = mime.trim().toLowerCase();
      const maxTotal = cleanMime.startsWith("video/") ? MAX_SOCIAL_VIDEO_BYTES : MAX_SOCIAL_MEDIA_BYTES;
      if (!Number.isSafeInteger(total) || total <= 0 || total > maxTotal) {
        throw new SvcFailure(
          total > maxTotal ? "big" : "bad",
          cleanMime.startsWith("video/") ? "social media video exceeds 50 MB limit" : "social media image exceeds 5 MB limit",
        );
      }
      if (!Number.isSafeInteger(offset) || offset < 0 || bytes.byteLength === 0 || offset + bytes.byteLength > total) {
        throw new SvcFailure("bad", "invalid chunk offset or length");
      }
      if (bytes.byteLength > MAX_SOCIAL_UPLOAD_CHUNK_BYTES + 65_536) {
        throw new SvcFailure("big", "upload chunk exceeds 4 MB limit");
      }
      mkdirSync(partsDir, { recursive: true, mode: 0o700 });
      const partFile = join(partsDir, safeName(cleanId));
      if (offset === 0) {
        writeFileSync(partFile, bytes, { mode: 0o600 });
        chmodSync(partFile, 0o600);
      } else {
        const curSize = statSync(partFile, { throwIfNoEntry: false })?.size ?? -1;
        if (curSize !== offset) throw new SvcFailure("bad", "out-of-order upload chunk");
        appendFileSync(partFile, bytes, { mode: 0o600 });
      }
      const sec = now / 1000;
      utimesSync(partFile, sec, sec);
      if (!done) return "";
      const assembled = new Uint8Array(readFileSync(partFile));
      rmSync(partFile, { force: true });
      if (assembled.byteLength !== total) throw new SvcFailure("bad", "incomplete staged media upload");
      return saveComplete(assembled, mime, now);
    },
    read(cidText) {
      let parsed: Cid;
      try {
        parsed = Cid.parse(cidText);
      } catch {
        return undefined;
      }
      if (parsed.codec !== RAW) return undefined;
      const file = join(dir, parsed.toString());
      if (!existsSync(file)) return undefined;
      try {
        return new Uint8Array(readFileSync(file));
      } catch {
        return undefined;
      }
    },
    sweep(referenced, before) {
      if (existsSync(partsDir)) {
        for (const entry of readdirSync(partsDir)) {
          const pf = join(partsDir, entry);
          const st = statSync(pf, { throwIfNoEntry: false });
          if (st && st.mtimeMs < before) rmSync(pf, { force: true });
        }
      }
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir)) {
        if (entry === "_parts" || referenced.has(entry)) continue;
        const file = join(dir, entry);
        const st = statSync(file, { throwIfNoEntry: false });
        if (st && st.mtimeMs < before) rmSync(file, { force: true });
      }
    },
  };
}

export interface PendingOAuth {
  readonly platform: SocialPlatform;
  /** The holder the account is being connected for: a resident, or the city. */
  readonly by: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly returnTo?: string;
  readonly secretKeyHex?: string;
  readonly authUrl?: string;
  readonly expiresAt: number;
}

const OAUTH_TTL_MS = 10 * 60_000;
const HANDOFF_TTL_MS = 30 * 60_000;

function isPending(x: unknown): x is PendingOAuth {
  if (typeof x !== "object" || x === null) return false;
  const o: Record<string, unknown> = { ...x };
  return (
    typeof o.platform === "string" &&
    SOCIAL_PLATFORMS.some((p) => p === o.platform) &&
    typeof o.by === "string" &&
    typeof o.verifier === "string" &&
    typeof o.redirectUri === "string" &&
    typeof o.expiresAt === "number" &&
    (o.returnTo === undefined || typeof o.returnTo === "string") &&
    (o.secretKeyHex === undefined || typeof o.secretKeyHex === "string") &&
    (o.authUrl === undefined || typeof o.authUrl === "string")
  );
}

/**
 * Short-lived PKCE and signer challenge table bound to the holder's DID. With a `file` it is kept there (mode 0600,
 * it holds verifiers), so a sign-in started before the host restarts still completes after it.
 */
export class PendingAuthTable {
  private readonly items = new Map<string, PendingOAuth>();
  private readonly now: () => number;
  private readonly file: string | undefined;

  constructor(now: () => number = Date.now, file?: string) {
    this.now = now;
    this.file = file;
    if (!file || !existsSync(file)) return;
    try {
      const kept: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (typeof kept !== "object" || kept === null) return;
      for (const [state, entry] of Object.entries(kept)) if (isPending(entry)) this.items.set(state, entry);
    } catch {
      this.items.clear();
    }
  }

  put(state: string, entry: Omit<PendingOAuth, "expiresAt">): void {
    this.sweep();
    const ttl = entry.returnTo === "/.well-known/pol-social/handoff" ? HANDOFF_TTL_MS : OAUTH_TTL_MS;
    this.items.set(state, { ...entry, expiresAt: this.now() + ttl });
    this.save();
  }

  /** The sign-in waiting under `state`, left in place. */
  peek(state: string, platform: SocialPlatform): PendingOAuth | undefined {
    this.sweep();
    const hit = this.items.get(state);
    return hit?.platform === platform ? hit : undefined;
  }

  take(state: string, platform: SocialPlatform, by?: string): PendingOAuth | undefined {
    this.sweep();
    const hit = this.items.get(state);
    if (!hit || hit.platform !== platform) return undefined;
    if (by !== undefined && hit.by !== by) return undefined;
    this.items.delete(state);
    this.save();
    return hit;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.items) {
      if (v.expiresAt <= t) this.items.delete(k);
    }
  }

  private save(): void {
    if (!this.file) return;
    writeAtomic(this.file, `${JSON.stringify(Object.fromEntries(this.items))}\n`, { mode: 0o600 });
  }
}

/** Where a city's sign-ins in progress are kept: `<root>/social/<city>/pending.json`. */
export function pendingFile(root: string, city: string): string {
  return join(root, "social", safeName(city), "pending.json");
}

/** Maximum replies cached on the host per social account. */
export const MAX_CACHED_REPLIES = 100;

/** One reply item stored in the host reply inbox cache. */
export interface CachedReply {
  readonly id: string;
  readonly postId: string;
  readonly authorName: string;
  readonly authorHandle: string;
  readonly text: string;
  readonly at: number;
  readonly url?: string;
  readonly repliedText?: string;
  readonly repliedAt?: number;
}

/** Per-account reply cache and sync metadata kept on disk by the host. */
export interface ReplyInboxEntry {
  readonly items: readonly CachedReply[];
  readonly syncedAt?: number;
  readonly cursor?: string;
  readonly lastError?: string;
  readonly backoffUntil?: number;
  readonly hotUntil?: number;
  readonly lastReadAt?: number;
}

/** Persistent per-account reply inbox cache under `<root>/social/<city>/replies/`. */
export interface ReplyInboxStore {
  read(platform: SocialPlatform, holder: string, account: string): ReplyInboxEntry | undefined;
  merge(
    platform: SocialPlatform,
    holder: string,
    account: string,
    incoming: readonly CachedReply[],
    meta: { readonly syncedAt: number; readonly cursor?: string },
  ): ReplyInboxEntry;
  markReplied(platform: SocialPlatform, holder: string, account: string, replyId: string, text: string, at: number): void;
  recordFailure(platform: SocialPlatform, holder: string, account: string, error: string, backoffUntil?: number): ReplyInboxEntry;
  markHot(platform: SocialPlatform, holder: string, account: string, until: number): void;
  touchRead(platform: SocialPlatform, holder: string, account: string, at: number): void;
  remove(platform: SocialPlatform, holder: string, account: string): void;
}

function isCachedReply(v: unknown): v is CachedReply {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    typeof r.postId === "string" &&
    typeof r.authorName === "string" &&
    typeof r.authorHandle === "string" &&
    typeof r.text === "string" &&
    typeof r.at === "number" &&
    (r.url === undefined || typeof r.url === "string") &&
    (r.repliedText === undefined || typeof r.repliedText === "string") &&
    (r.repliedAt === undefined || typeof r.repliedAt === "number")
  );
}

function isInboxEntry(v: unknown): v is ReplyInboxEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    Array.isArray(e.items) &&
    e.items.every(isCachedReply) &&
    (e.syncedAt === undefined || typeof e.syncedAt === "number") &&
    (e.cursor === undefined || typeof e.cursor === "string") &&
    (e.lastError === undefined || typeof e.lastError === "string") &&
    (e.backoffUntil === undefined || typeof e.backoffUntil === "number") &&
    (e.hotUntil === undefined || typeof e.hotUntil === "number") &&
    (e.lastReadAt === undefined || typeof e.lastReadAt === "number")
  );
}

/** Disk-backed reply inbox store under `<root>/social/<city>/replies/<platform>/<holder>/<account>.json`, mode 0600. */
export function fileReplyInbox(root: string, city: string, warn?: (message: string) => void): ReplyInboxStore {
  const base = join(root, "social", safeName(city), "replies");
  const files = new Map<string, StateFile<ReplyInboxEntry>>();
  const keyOf = (platform: SocialPlatform, holder: string, account: string): string => `${platform}\0${holder}\0${account}`;
  const pathOf = (platform: SocialPlatform, holder: string, account: string): string =>
    join(base, platform, safeName(holder), `${safeName(account)}.json`);

  const stateOf = (platform: SocialPlatform, holder: string, account: string): StateFile<ReplyInboxEntry> => {
    const k = keyOf(platform, holder, account);
    let f = files.get(k);
    if (!f) {
      f = new StateFile<ReplyInboxEntry>(pathOf(platform, holder, account), {
        read: (v) => (isInboxEntry(v) ? v : undefined),
        empty: () => ({ items: [] }),
        ...(warn ? { warn } : {}),
      });
      files.set(k, f);
    }
    return f;
  };

  const loadExisting = (platform: SocialPlatform, holder: string, account: string): ReplyInboxEntry | undefined => {
    const p = pathOf(platform, holder, account);
    if (!existsSync(p) && !existsSync(`${p}.bak`)) return undefined;
    try {
      return stateOf(platform, holder, account).load();
    } catch {
      return undefined;
    }
  };

  const saveEntry = (platform: SocialPlatform, holder: string, account: string, entry: ReplyInboxEntry): void => {
    try {
      stateOf(platform, holder, account).save(entry);
    } catch (err) {
      warn?.(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    read(platform, holder, account) {
      return loadExisting(platform, holder, account);
    },
    merge(platform, holder, account, incoming, meta) {
      const prev = loadExisting(platform, holder, account) ?? { items: [] };
      const byId = new Map<string, CachedReply>();
      for (const old of prev.items) byId.set(old.id, old);
      for (const item of incoming) {
        const existing = byId.get(item.id);
        byId.set(item.id, {
          ...item,
          ...(item.repliedText !== undefined
            ? { repliedText: item.repliedText }
            : existing?.repliedText !== undefined
              ? { repliedText: existing.repliedText }
              : {}),
          ...(item.repliedAt !== undefined
            ? { repliedAt: item.repliedAt }
            : existing?.repliedAt !== undefined
              ? { repliedAt: existing.repliedAt }
              : {}),
        });
      }
      const merged = [...byId.values()]
        .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .slice(0, MAX_CACHED_REPLIES);
      const next: ReplyInboxEntry = {
        items: merged,
        syncedAt: meta.syncedAt,
        ...(meta.cursor !== undefined ? { cursor: meta.cursor } : prev.cursor !== undefined ? { cursor: prev.cursor } : {}),
        ...(prev.hotUntil !== undefined ? { hotUntil: prev.hotUntil } : {}),
        ...(prev.lastReadAt !== undefined ? { lastReadAt: prev.lastReadAt } : {}),
      };
      saveEntry(platform, holder, account, next);
      return next;
    },
    markReplied(platform, holder, account, replyId, text, at) {
      const prev = loadExisting(platform, holder, account);
      if (!prev) return;
      let changed = false;
      const items = prev.items.map((item) => {
        if (item.id !== replyId) return item;
        changed = true;
        return { ...item, repliedText: text, repliedAt: at };
      });
      if (!changed) return;
      saveEntry(platform, holder, account, { ...prev, items });
    },
    recordFailure(platform, holder, account, error, backoffUntil) {
      const prev = loadExisting(platform, holder, account) ?? { items: [] };
      const next: ReplyInboxEntry = {
        ...prev,
        lastError: error,
        ...(backoffUntil !== undefined ? { backoffUntil } : {}),
      };
      saveEntry(platform, holder, account, next);
      return next;
    },
    markHot(platform, holder, account, until) {
      const prev = loadExisting(platform, holder, account) ?? { items: [] };
      const hotUntil = Math.max(prev.hotUntil ?? 0, until);
      saveEntry(platform, holder, account, { ...prev, hotUntil });
    },
    touchRead(platform, holder, account, at) {
      const prev = loadExisting(platform, holder, account) ?? { items: [] };
      if (prev.lastReadAt !== undefined && at - prev.lastReadAt < 60_000) return;
      saveEntry(platform, holder, account, { ...prev, lastReadAt: at });
    },
    remove(platform, holder, account) {
      const p = pathOf(platform, holder, account);
      files.delete(keyOf(platform, holder, account));
      rmSync(p, { force: true });
      rmSync(`${p}.bak`, { force: true });
    },
  };
}

/** Audited social operation performed on behalf of another credential holder. */
export type SocialAuditAction = "publish" | "schedule" | "scheduled_publish" | "remove" | "replies" | "reply";

/** Persistent audit record written whenever an operator acts with a delegated or city social account. */
export interface SocialAuditEntry {
  readonly at: number;
  readonly city: string;
  readonly platform: SocialPlatform;
  readonly action: SocialAuditAction;
  readonly by: string;
  readonly holder: string;
  readonly account: string;
  readonly handle?: string;
  readonly jobId?: string;
  readonly status?: string;
  readonly postIds?: readonly string[];
}

/** Append-only audit trail for delegated social actions on a city host. */
export interface SocialAuditLog {
  append(entry: SocialAuditEntry): void;
  read(): SocialAuditEntry[];
}

/** Stores delegated social action audit records as mode-0600 JSON lines under `<root>/social/<city>/audit.jsonl`. */
export function fileSocialAuditLog(root: string, city: string, warn?: (msg: string) => void): SocialAuditLog {
  const dir = join(root, "social", safeName(city));
  const file = join(dir, "audit.jsonl");

  return {
    append(entry) {
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
        chmodSync(file, 0o600);
      } catch (err) {
        warn?.(err instanceof Error ? err.message : String(err));
      }
    },
    read() {
      if (!existsSync(file)) return [];
      try {
        const out: SocialAuditEntry[] = [];
        for (const line of readFileSync(file, "utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as SocialAuditEntry;
            if (parsed && typeof parsed === "object" && typeof parsed.by === "string" && typeof parsed.holder === "string") {
              out.push(parsed);
            }
          } catch {}
        }
        return out;
      } catch (err) {
        warn?.(err instanceof Error ? err.message : String(err));
        return [];
      }
    },
  };
}

/** How long completed immediate publish and reply receipts stay valid on the host. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

/** Maximum completed receipts retained per social platform. */
export const IDEMPOTENCY_MAX_PER_PLATFORM = 500;

/** Stored receipt for a completed or partially completed `publish` call. */
export interface SocialPublishReceipt {
  readonly kind: "publish";
  readonly platform: SocialPlatform;
  readonly by: string;
  readonly id: string;
  readonly items: readonly SentItem[];
  readonly error?: string;
  readonly at: number;
}

/** Stored receipt for a completed `reply` call. */
export interface SocialReplyReceipt {
  readonly kind: "reply";
  readonly platform: SocialPlatform;
  readonly by: string;
  readonly id: string;
  readonly item: SentItem;
  readonly at: number;
}

/** Stored idempotency receipt on a social host. */
export type SocialIdempotencyReceipt = SocialPublishReceipt | SocialReplyReceipt;

/** Bounded store of completed publish and reply receipts so client retries never double-post. */
export interface SocialIdempotencyStore {
  readPublish(platform: SocialPlatform, by: string, id: string, now: number): SocialPublishReceipt | undefined;
  writePublish(receipt: SocialPublishReceipt, now: number): void;
  readReply(platform: SocialPlatform, by: string, id: string, now: number): SocialReplyReceipt | undefined;
  writeReply(receipt: SocialReplyReceipt, now: number): void;
}

function isSentItem(v: unknown): v is SentItem {
  return typeof v === "object" && v !== null && "id" in v && typeof v.id === "string" && "url" in v && typeof v.url === "string";
}

function isIdempotencyReceipt(v: unknown): v is SocialIdempotencyReceipt {
  if (typeof v !== "object" || v === null) return false;
  if (!("kind" in v) || !("platform" in v) || !("by" in v) || !("id" in v) || !("at" in v)) return false;
  if (typeof v.platform !== "string" || !(SOCIAL_PLATFORMS as readonly string[]).includes(v.platform)) return false;
  if (typeof v.by !== "string" || typeof v.id !== "string" || typeof v.at !== "number") return false;
  if (v.kind === "publish") {
    if (!("items" in v) || !Array.isArray(v.items) || !v.items.every(isSentItem)) return false;
    if ("error" in v && v.error !== undefined && typeof v.error !== "string") return false;
    return true;
  }
  if (v.kind === "reply") {
    return "item" in v && isSentItem(v.item);
  }
  return false;
}

function pruneIdempotencyReceipts(list: readonly SocialIdempotencyReceipt[], now: number): SocialIdempotencyReceipt[] {
  const fresh = list.filter((r) => now - r.at <= IDEMPOTENCY_TTL_MS);
  fresh.sort((a, b) => b.at - a.at);
  const perPlatform = new Map<SocialPlatform, number>();
  const out: SocialIdempotencyReceipt[] = [];
  for (const r of fresh) {
    const used = perPlatform.get(r.platform) ?? 0;
    if (used >= IDEMPOTENCY_MAX_PER_PLATFORM) continue;
    perPlatform.set(r.platform, used + 1);
    out.push(r);
  }
  return out;
}

function upsertIdempotencyReceipt(
  list: readonly SocialIdempotencyReceipt[],
  entry: SocialIdempotencyReceipt,
  now: number,
): SocialIdempotencyReceipt[] {
  const withoutSame = list.filter(
    (r) => !(r.kind === entry.kind && r.platform === entry.platform && r.by === entry.by && r.id === entry.id),
  );
  return pruneIdempotencyReceipts([entry, ...withoutSame], now);
}

/** In-memory idempotency receipt store for single-process providers and unit tests. */
export function memorySocialIdempotencyStore(): SocialIdempotencyStore {
  let entries: SocialIdempotencyReceipt[] = [];
  return {
    readPublish(platform, by, id, now) {
      const hit = entries.find(
        (r): r is SocialPublishReceipt =>
          r.kind === "publish" && r.platform === platform && r.by === by && r.id === id && now - r.at <= IDEMPOTENCY_TTL_MS,
      );
      return hit;
    },
    writePublish(receipt, now) {
      entries = upsertIdempotencyReceipt(entries, receipt, now);
    },
    readReply(platform, by, id, now) {
      const hit = entries.find(
        (r): r is SocialReplyReceipt =>
          r.kind === "reply" && r.platform === platform && r.by === by && r.id === id && now - r.at <= IDEMPOTENCY_TTL_MS,
      );
      return hit;
    },
    writeReply(receipt, now) {
      entries = upsertIdempotencyReceipt(entries, receipt, now);
    },
  };
}

/** Disk-backed idempotency receipt store at `<root>/social/<city>/idempotency.json`, mode 0600. */
export function fileSocialIdempotencyStore(root: string, city: string, warn?: (message: string) => void): SocialIdempotencyStore {
  const dir = join(root, "social", safeName(city));
  const path = join(dir, "idempotency.json");
  const file = new StateFile<SocialIdempotencyReceipt[]>(path, {
    read: (v) => (Array.isArray(v) && v.every(isIdempotencyReceipt) ? v : undefined),
    empty: () => [],
    ...(warn ? { warn } : {}),
  });

  const load = (): SocialIdempotencyReceipt[] => {
    if (!existsSync(path) && !existsSync(`${path}.bak`)) return [];
    try {
      return file.load();
    } catch (err) {
      warn?.(err instanceof Error ? err.message : String(err));
      return [];
    }
  };

  const save = (next: SocialIdempotencyReceipt[]): void => {
    try {
      file.save(next);
    } catch (err) {
      warn?.(err instanceof Error ? err.message : String(err));
    }
  };

  return {
    readPublish(platform, by, id, now) {
      return load().find(
        (r): r is SocialPublishReceipt =>
          r.kind === "publish" && r.platform === platform && r.by === by && r.id === id && now - r.at <= IDEMPOTENCY_TTL_MS,
      );
    },
    writePublish(receipt, now) {
      save(upsertIdempotencyReceipt(load(), receipt, now));
    },
    readReply(platform, by, id, now) {
      return load().find(
        (r): r is SocialReplyReceipt =>
          r.kind === "reply" && r.platform === platform && r.by === by && r.id === id && now - r.at <= IDEMPOTENCY_TTL_MS,
      );
    },
    writeReply(receipt, now) {
      save(upsertIdempotencyReceipt(load(), receipt, now));
    },
  };
}
