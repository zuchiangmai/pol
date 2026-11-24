// Per-resident credential files (`0600`), persistent scheduled-post queue, and
// short-lived OAuth PKCE state for `@pol/svc-social`. Kept under `<root>/social/<city>/`,
// readable only by the host process and never exposed in Zu records or call responses.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SocialPlatform } from "@pol/contract/svc/social";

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

export interface ScheduledJob {
  readonly id: string;
  readonly platform: SocialPlatform;
  readonly by: string;
  readonly runAt: number;
  readonly posts: readonly SocialPostIn[];
  readonly channel?: string;
  readonly caption?: string;
  readonly preview: string;
  readonly status: "queued" | "sent" | "failed";
  readonly url?: string;
  readonly error?: string;
  readonly createdAt: number;
}

export interface ResidentCredStore {
  read(platform: SocialPlatform, did: string): SocialCred | undefined;
  write(platform: SocialPlatform, did: string, cred: SocialCred | undefined): void;
}

const safeName = (raw: string): string => raw.replace(/[^A-Za-z0-9._-]/g, "_");

/** Stores each resident's credentials per platform at `<root>/social/<city>/<platform>/<did>.json`, mode 0600. */
export function fileResidentCreds(root: string, city: string): ResidentCredStore {
  const base = join(root, "social", safeName(city));
  const pathOf = (platform: SocialPlatform, did: string): string => join(base, platform, `${safeName(did)}.json`);
  return {
    read(platform, did) {
      const file = pathOf(platform, did);
      if (!existsSync(file)) return undefined;
      try {
        return JSON.parse(readFileSync(file, "utf8")) as SocialCred;
      } catch {
        return undefined;
      }
    },
    write(platform, did, cred) {
      const dir = join(base, platform);
      const file = pathOf(platform, did);
      if (cred === undefined) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(cred)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    },
  };
}

export interface QueueStore {
  list(platform: SocialPlatform, by: string): ScheduledJob[];
  countQueued(platform: SocialPlatform, by: string): number;
  upsert(job: ScheduledJob): void;
  cancel(platform: SocialPlatform, by: string, id: string): void;
  cancelAll(platform: SocialPlatform, by: string): void;
  due(now: number): ScheduledJob[];
}

/** Persistent scheduled-job queue for a city, stored at `<root>/social/<city>/queue.json`, mode 0600. */
export function fileQueueStore(root: string, city: string): QueueStore {
  const dir = join(root, "social", safeName(city));
  const file = join(dir, "queue.json");
  let cache: ScheduledJob[] | undefined;

  const load = (): ScheduledJob[] => {
    if (cache !== undefined) return cache;
    if (!existsSync(file)) {
      cache = [];
      return cache;
    }
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      cache = Array.isArray(parsed) ? (parsed as ScheduledJob[]) : [];
    } catch {
      cache = [];
    }
    return cache;
  };

  const save = (next: ScheduledJob[]): void => {
    // Keep at most the latest 500 finished jobs so the file stays bounded.
    const queued = next.filter((j) => j.status === "queued");
    const done = next
      .filter((j) => j.status !== "queued")
      .sort((a, b) => b.runAt - a.runAt)
      .slice(0, 500);
    cache = [...queued, ...done];
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  };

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
      const rest = load().filter((j) => !(j.platform === job.platform && j.by === job.by && j.id === job.id));
      save([...rest, job]);
    },
    cancel(platform, by, id) {
      save(load().filter((j) => !(j.platform === platform && j.by === by && j.id === id && j.status === "queued")));
    },
    cancelAll(platform, by) {
      save(load().filter((j) => !(j.platform === platform && j.by === by && j.status === "queued")));
    },
    due(now) {
      return load()
        .filter((j) => j.status === "queued" && j.runAt <= now)
        .sort((a, b) => a.runAt - b.runAt);
    },
  };
}

export interface PendingOAuth {
  readonly platform: SocialPlatform;
  readonly by: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly returnTo?: string;
  readonly secretKeyHex?: string;
  readonly expiresAt: number;
}

const OAUTH_TTL_MS = 10 * 60_000;

/** Short-lived in-memory PKCE and signer challenge table bound to the resident's DID. */
export class PendingAuthTable {
  private readonly items = new Map<string, PendingOAuth>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  put(state: string, entry: Omit<PendingOAuth, "expiresAt">): void {
    this.sweep();
    this.items.set(state, { ...entry, expiresAt: this.now() + OAUTH_TTL_MS });
  }

  take(state: string, platform: SocialPlatform, by?: string): PendingOAuth | undefined {
    this.sweep();
    const hit = this.items.get(state);
    if (!hit || hit.platform !== platform) return undefined;
    if (by !== undefined && hit.by !== by) return undefined;
    this.items.delete(state);
    return hit;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, v] of this.items) {
      if (v.expiresAt <= t) this.items.delete(k);
    }
  }
}
