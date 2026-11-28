// Per-account credential files (`0600`), persistent scheduled-post queue, and
// short-lived OAuth PKCE state for `@pol/svc-social`. Kept under `<root>/social/<city>/`,
// readable only by the host process and never exposed in Zu records or call responses.
//
// An account has a holder: a resident's DID, or the city's DID for the accounts the
// city holds. A holder may keep several accounts on one platform.

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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
  readonly secret?: string;
  readonly pds?: string;
  readonly fid?: string;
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

export interface AccountCredStore {
  /** A holder's accounts on a platform, the one connected first leading. */
  list(platform: SocialPlatform, holder: string): SocialCred[];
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
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(cred)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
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
        if (cred?.account?.id) out.push(cred);
      }
      return out.sort((a, b) => a.at - b.at || (a.account.id < b.account.id ? -1 : 1));
    },
    read(platform, holder, account) {
      adopt(platform, holder);
      const file = pathOf(platform, holder, account);
      return existsSync(file) ? readCred(file) : undefined;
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

export interface QueueStore {
  list(platform: SocialPlatform, by: string): ScheduledJob[];
  countQueued(platform: SocialPlatform, by: string): number;
  /** Keeps `job` in place of the one with its platform, asker, id and account. */
  upsert(job: ScheduledJob): void;
  /** Takes a waiting job off the queue: the one for `account`, or with no account named, every one of that id. */
  cancel(platform: SocialPlatform, by: string, id: string, account?: string): void;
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
    // A finished job is kept until the one who queued it has read it back, so the cap is counted for each asker, not
    // for the city: someone else's posts never push a job out before its owner has seen it. An asker has at most
    // QUEUED_PER_ASKER jobs waiting and reads the queue back before queuing more, so no more than that many can
    // finish unread; they are the newest, and the cap is twice that.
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
    a.platform === b.platform && a.by === b.by && a.id === b.id && (a.account ?? "") === (b.account ?? "");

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
    cancel(platform, by, id, account) {
      save(
        load().filter(
          (j) =>
            !(
              j.platform === platform &&
              j.by === by &&
              j.id === id &&
              j.status === "queued" &&
              (account === undefined || (j.account ?? "") === account)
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

/** Content-addressed staging store for unpublished social media blobs under `<root>/social/<city>/media/`. */
export interface SocialMediaStore {
  put(bytes: Uint8Array, mime: string, now?: number): string;
  read(cidText: string): Uint8Array | undefined;
  sweep(referenced: ReadonlySet<string>, before: number): void;
}

/** Keeps staged social media blobs at `<root>/social/<city>/media/<cid>`, mode 0600. */
export function fileSocialMedia(root: string, city: string): SocialMediaStore {
  const dir = join(root, "social", safeName(city), "media");
  return {
    put(bytes, mime, now = Date.now()) {
      if (!/^image\/(jpeg|png|webp|gif)$/i.test(mime.trim()) || !isSupportedImageBytes(bytes)) {
        throw new SvcFailure("bad", "media must be a valid JPEG, PNG, WebP, or GIF image");
      }
      if (bytes.byteLength > MAX_SOCIAL_MEDIA_BYTES) {
        throw new SvcFailure("big", "social media image exceeds 5 MB limit");
      }
      const cid = Cid.of(RAW, bytes).toString();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, cid);
      writeFileSync(file, bytes, { mode: 0o600 });
      chmodSync(file, 0o600);
      const sec = now / 1000;
      utimesSync(file, sec, sec);
      return cid;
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
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir)) {
        if (referenced.has(entry)) continue;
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
  readonly expiresAt: number;
}

const OAUTH_TTL_MS = 10 * 60_000;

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
    (o.secretKeyHex === undefined || typeof o.secretKeyHex === "string")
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
    this.items.set(state, { ...entry, expiresAt: this.now() + OAUTH_TTL_MS });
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
