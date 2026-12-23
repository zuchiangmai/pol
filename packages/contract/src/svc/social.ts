import { type CallShape, type FieldShape, service } from "@pol/zu";

export const SOCIAL_PLATFORMS = ["x", "ins", "fb", "threads", "bsky", "farcaster"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

/** Zu record type for sharing a bound social account with specific city members or office roles. */
export const SOCIAL_GRANT_TYPE = "social/grant";

/** City office roles eligible to receive delegated social account access. */
export const SOCIAL_GRANT_ROLES = ["coordinator", "curator"] as const;

/** City office role authorized in a `social/grant` record. */
export type SocialGrantRole = (typeof SOCIAL_GRANT_ROLES)[number];

/** Validated body of a `social/grant` record. */
export interface SocialGrant {
  readonly platform: SocialPlatform;
  readonly holder: string;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly shared: boolean;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

const DID_REF = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/;

function encodeKeySegment(raw: string): string {
  let out = "";
  for (const ch of raw) {
    if (/[A-Za-z0-9.-]/.test(ch)) out += ch;
    else if (ch === "_") out += "__";
    else if (ch === ":") out += "_c";
    else if (ch === "~") out += "_t";
    else out += `_u${(ch.codePointAt(0) ?? 0).toString(16)}_`;
  }
  return out;
}

function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** Deterministic Zu record key for a `(platform, holder, account)` grant path. */
export function grantKey(platform: SocialPlatform, holder: string, account: string): string {
  const full = `${platform}~${encodeKeySegment(holder)}~${encodeKeySegment(account)}`;
  if (full.length <= 512) return full;
  const suffix = fnv1aHex(`${platform}\u0000${holder}\u0000${account}`);
  return `${full.slice(0, 503)}~${suffix}`;
}

/** Parses and validates a `social/grant` record body; returns `undefined` for malformed bodies. */
export function parseSocialGrant(body: Readonly<Record<string, unknown>> | undefined): SocialGrant | undefined {
  if (!body) return undefined;
  const platformRaw = body.platform;
  if (typeof platformRaw !== "string" || !(SOCIAL_PLATFORMS as readonly string[]).includes(platformRaw)) return undefined;
  const holder = typeof body.holder === "string" ? body.holder.trim() : "";
  const account = typeof body.account === "string" ? body.account.trim() : "";
  if (!holder || holder.length > 256 || !account || account.length > 256) return undefined;
  if (typeof body.shared !== "boolean") return undefined;

  const members: string[] = [];
  if (body.members !== undefined) {
    if (!Array.isArray(body.members)) return undefined;
    const seen = new Set<string>();
    for (const raw of body.members) {
      if (typeof raw !== "string") return undefined;
      const did = raw.trim();
      if (!DID_REF.test(did) || did.length > 256 || seen.has(did)) continue;
      seen.add(did);
      members.push(did);
      if (members.length >= 100) break;
    }
  }

  const roles: SocialGrantRole[] = [];
  if (body.roles !== undefined) {
    if (!Array.isArray(body.roles)) return undefined;
    const seen = new Set<string>();
    for (const raw of body.roles) {
      if (typeof raw !== "string" || !(SOCIAL_GRANT_ROLES as readonly string[]).includes(raw) || seen.has(raw)) continue;
      seen.add(raw);
      roles.push(raw as SocialGrantRole);
    }
  }

  const handle = typeof body.handle === "string" ? body.handle.trim().slice(0, 200) : "";
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 500) : "";
  return {
    platform: platformRaw as SocialPlatform,
    holder,
    account,
    ...(handle ? { handle } : {}),
    ...(name ? { name } : {}),
    shared: body.shared,
    members,
    roles,
  };
}

/** Returns true when `grant` is active and authorizes `did` directly or via an active role. */
export function isSocialGrantee(grant: SocialGrant, did: string, hasRole: (role: SocialGrantRole) => boolean): boolean {
  if (!grant.shared) return false;
  return grant.members.includes(did) || grant.roles.some((role) => hasRole(role));
}

/**
 * Zu record type for one of the city's posting entities: a named group of the city's own accounts (one per platform).
 * Entities are peers; coordinators sign them to the city, and the newest signed version of a key wins.
 */
export const SOCIAL_ENTITY_TYPE = "social/entity";

/** One city account an entity posts from. */
export interface SocialEntityAccount {
  readonly platform: SocialPlatform;
  readonly account: string;
}

/** Validated body of a `social/entity` record. */
export interface SocialEntity {
  readonly name: string;
  /** When the entity was first made, in milliseconds; entities are listed in this order. */
  readonly since: number;
  /** The entity's accounts, at most one per platform. */
  readonly accounts: readonly SocialEntityAccount[];
  /** True once a coordinator removed the entity; its accounts stay bound to the city. */
  readonly removed: boolean;
}

/** Longest entity name, in characters. */
export const SOCIAL_ENTITY_NAME_MAX = 40;

/** Parses and validates a `social/entity` record body; returns `undefined` for malformed bodies. */
export function parseSocialEntity(body: Readonly<Record<string, unknown>> | undefined): SocialEntity | undefined {
  if (!body) return undefined;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || [...name].length > SOCIAL_ENTITY_NAME_MAX) return undefined;
  const since = body.since;
  if (typeof since !== "number" || !Number.isSafeInteger(since) || since < 0) return undefined;
  if (!Array.isArray(body.accounts)) return undefined;
  const accounts: SocialEntityAccount[] = [];
  for (const raw of body.accounts) {
    if (typeof raw !== "object" || raw === null) return undefined;
    const platform: unknown = "platform" in raw ? raw.platform : undefined;
    const account: unknown = "account" in raw ? raw.account : undefined;
    if (typeof platform !== "string" || !(SOCIAL_PLATFORMS as readonly string[]).includes(platform)) return undefined;
    if (typeof account !== "string" || !account.trim() || account.length > 256) return undefined;
    if (accounts.some((a) => a.platform === platform)) continue;
    accounts.push({ platform: platform as SocialPlatform, account: account.trim() });
  }
  return { name, since, accounts, removed: body.removed === true };
}

/** One signed version of a `social/entity` record, as a fold keeps it. */
export interface SocialEntityVersion {
  readonly key: string;
  readonly by: string;
  readonly at: number;
  readonly cid: string;
  readonly pending: boolean;
  readonly entity: SocialEntity;
}

/** A city's entity as it stands now. */
export interface ResolvedSocialEntity {
  readonly key: string;
  readonly name: string;
  readonly since: number;
  readonly accounts: readonly SocialEntityAccount[];
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
}

/**
 * The city's entities now: for each key the newest version a coordinator signed, removed ones left out, oldest first.
 * An account claimed by two entities stays with the one made first.
 */
export function resolveSocialEntities(
  versions: readonly SocialEntityVersion[],
  isCoordinator: (did: string) => boolean,
): readonly ResolvedSocialEntity[] {
  const winners = new Map<string, SocialEntityVersion>();
  for (const v of versions) {
    if (!isCoordinator(v.by)) continue;
    const prev = winners.get(v.key);
    if (!prev || v.at > prev.at || (v.at === prev.at && v.cid > prev.cid)) winners.set(v.key, v);
  }
  const live = [...winners.values()]
    .filter((v) => !v.entity.removed)
    .sort((a, b) => a.entity.since - b.entity.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const taken = new Set<string>();
  return live.map((v) => {
    const accounts = v.entity.accounts.filter((a) => {
      const id = `${a.platform}\u0000${a.account}`;
      if (taken.has(id)) return false;
      taken.add(id);
      return true;
    });
    return { key: v.key, name: v.entity.name, since: v.entity.since, accounts, by: v.by, at: v.at, pending: v.pending };
  });
}

const ACCOUNT = {
  type: "map",
  req: ["id", "handle", "name"],
  fields: {
    id: { type: "string" },
    handle: { type: "string" },
    name: { type: "string" },
    avatar: { type: "string" },
  },
} as const satisfies FieldShape;

const OWNER = { type: "string", doc: "Whose account: me (the caller, the default), city, or delegated." } as const satisfies FieldShape;
const HOLDER = { type: "string", doc: "DID of the credential holder when using a delegated account." } as const satisfies FieldShape;
const ACCOUNT_ID = {
  type: "string",
  doc: "The platform's id of the account to use; may be left out while the holder has only one.",
} as const satisfies FieldShape;

const ACCOUNT_STATE = {
  type: "map",
  req: ["id", "handle", "name", "owner", "broken"],
  fields: {
    id: { type: "string" },
    handle: { type: "string" },
    name: { type: "string" },
    avatar: { type: "string" },
    owner: OWNER,
    holder: HOLDER,
    broken: { type: "boolean" },
  },
} as const satisfies FieldShape;

const MEDIA_IN = {
  type: "map",
  req: ["cid", "mime"],
  fields: {
    cid: { type: "string", doc: "CID of the blob already uploaded to the city host." },
    mime: { type: "string", doc: "Media type such as image/jpeg or image/png." },
    alt: { type: "string", doc: "Accessible description for the image." },
  },
} as const satisfies FieldShape;

const POST_IN = {
  type: "map",
  req: ["text"],
  fields: {
    text: { type: "string" },
    media: { type: "list", items: MEDIA_IN },
  },
} as const satisfies FieldShape;

const ARTICLE_BLOCK_IN = {
  type: "map",
  req: ["kind"],
  fields: {
    kind: { type: "string", doc: "heading, paragraph, quote, or image." },
    text: { type: "string" },
    html: { type: "string", doc: "Optional sanitized inline rich HTML (bold, italic, links, bullet/ordered lists) for X Articles." },
    media: MEDIA_IN,
    caption: { type: "string" },
  },
} as const satisfies FieldShape;

const ARTICLE_IN = {
  type: "map",
  req: ["title", "blocks"],
  fields: {
    title: { type: "string" },
    lead: { type: "string" },
    cover: MEDIA_IN,
    blocks: { type: "list", items: ARTICLE_BLOCK_IN },
    draftOnly: {
      type: "boolean",
      doc: "When true, creates an X Article draft in the account's drafts without publishing immediately.",
    },
  },
} as const satisfies FieldShape;

const PUBLISHED_ITEM = {
  type: "map",
  req: ["id", "url"],
  fields: {
    id: { type: "string" },
    url: { type: "string" },
  },
} as const satisfies FieldShape;

const JOB_OUT = {
  type: "map",
  req: ["id", "runAt", "preview", "status"],
  fields: {
    id: { type: "string" },
    runAt: { type: "integer", doc: "Scheduled time in milliseconds since 1970." },
    preview: { type: "string" },
    status: { type: "string", doc: "queued, sent, partial (a thread stopped midway), or failed." },
    url: { type: "string" },
    error: { type: "string" },
    account: ACCOUNT_ID,
    owner: OWNER,
    holder: HOLDER,
    handle: { type: "string" },
    items: { type: "list", items: PUBLISHED_ITEM, doc: "Every post that went out, in order." },
    posts: { type: "list", items: POST_IN, doc: "What was scheduled, so any device of the caller can write the receipt." },
    attempts: { type: "integer", doc: "How many times the host has tried." },
  },
} as const satisfies FieldShape;

const REPLY_OUT = {
  type: "map",
  req: ["id", "postId", "authorName", "authorHandle", "text", "at"],
  fields: {
    id: { type: "string" },
    postId: { type: "string" },
    authorName: { type: "string" },
    authorHandle: { type: "string" },
    text: { type: "string" },
    at: { type: "integer", doc: "Milliseconds since 1970." },
    url: { type: "string" },
    repliedText: { type: "string", doc: "Reply sent from this host, when known." },
    repliedAt: { type: "integer", doc: "Milliseconds since 1970 when the reply went out." },
  },
} as const satisfies FieldShape;

const REFUSED = { refused: "The external platform did not accept the request; text says why." } as const;

const REQUEST_ID = {
  type: "string",
  doc: "Optional client idempotency key so retries after a dropped response never double-post.",
} as const satisfies FieldShape;

const APP_KEY = {
  type: "map",
  req: ["name", "key", "from"],
  fields: {
    name: {
      type: "string",
      doc: "clientId and clientSecret on x, appId and appSecret on ins, fb and threads, apiKey (Neynar) on farcaster.",
    },
    key: { type: "string", doc: "missing, or unknown: set, not tried by the host on its own." },
    from: { type: "string", doc: "city (set by a coordinator), host (the host's environment), or empty with none." },
  },
} as const satisfies FieldShape;

const APP_KEYS = {
  type: "map",
  req: ["keys"],
  fields: { keys: { type: "list", items: APP_KEY, doc: "Every credential this platform's application needs; none on bsky." } },
} as const satisfies FieldShape;

const SOCIAL_CALLS = {
  state: {
    doc: "Whether the caller is signed in on this platform, as whom, how many scheduled posts wait, and every account the caller may use.",
    ret: {
      type: "map",
      req: ["on", "broken", "authKind", "queued"],
      fields: {
        on: { type: "boolean" },
        broken: { type: "boolean" },
        authKind: { type: "string", doc: "oauth, password, or signer." },
        queued: { type: "integer" },
        account: ACCOUNT,
        accounts: {
          type: "list",
          items: ACCOUNT_STATE,
          doc: "The caller's own accounts, then the city's and delegated accounts the caller may use.",
        },
      },
    },
  },
  auth: {
    doc: "Starts an authorization flow (OAuth PKCE URL or Farcaster signer request) for the caller.",
    args: {
      type: "map",
      fields: {
        redirectUri: { type: "string" },
        returnTo: { type: "string", doc: "Safe relative page path (e.g. /post) to return to after OAuth callback." },
        handle: { type: "string", doc: "Optional handle or PDS hint for federated OAuth." },
        owner: OWNER,
      },
    },
    ret: {
      type: "map",
      req: ["kind"],
      fields: {
        kind: { type: "string", doc: "oauth, password, or signer." },
        url: { type: "string" },
        state: { type: "string" },
        publicKey: { type: "string" },
      },
    },
    errs: REFUSED,
  },
  login: {
    doc: "Completes sign-in for the caller with an OAuth code, app password, or Farcaster signer.",
    args: {
      type: "map",
      req: ["kind"],
      fields: {
        kind: { type: "string", doc: "oauth, password, or signer." },
        handle: { type: "string" },
        secret: { type: "string" },
        pds: { type: "string" },
        code: { type: "string" },
        state: { type: "string" },
        redirectUri: { type: "string" },
        fid: { type: "string" },
        apiKey: { type: "string", doc: "Optional personal relay API key (e.g. Neynar API key for Farcaster)." },
        owner: OWNER,
      },
    },
    ret: { type: "map", req: ["account"], fields: { account: ACCOUNT } },
    errs: REFUSED,
  },
  logout: {
    doc: "Disconnects one account on this platform and removes its stored token and its pending schedule.",
    args: { type: "map", fields: { owner: OWNER, account: ACCOUNT_ID } },
  },
  upload: {
    doc: "Stages an image or short video blob on the host (single call, <= 4 MiB chunks, or existing host blob CID) for an upcoming post.",
    args: {
      type: "map",
      req: ["mime"],
      fields: {
        cid: { type: "string", doc: "CID of a raw blob already stored on the city host, staged without re-uploading bytes." },
        bytes: { type: "bytes" },
        mime: { type: "string" },
        uploadId: { type: "string", doc: "Client staging id when uploading a media blob across multiple chunks." },
        offset: { type: "integer", doc: "Byte offset of this chunk within the staged blob." },
        total: { type: "integer", doc: "Total byte length of the staged blob." },
        done: { type: "boolean", doc: "True on the final chunk, sealing the staged blob and returning its CID." },
      },
    },
    ret: {
      type: "map",
      fields: { cid: { type: "string" } },
    },
    errs: {
      "not-found": "The referenced blob is not stored on this host yet.",
    },
  },
  publish: {
    doc: "Publishes a single post, a thread, or an Instagram media carousel immediately.",
    args: {
      type: "map",
      req: ["posts"],
      fields: {
        id: REQUEST_ID,
        posts: { type: "list", items: POST_IN },
        article: ARTICLE_IN,
        channel: { type: "string", doc: "Optional channel identifier (e.g. Farcaster channel)." },
        caption: { type: "string", doc: "Merged caption for Instagram carousel posts." },
        replyToId: { type: "string", doc: "Remote id of the parent post when continuing a stopped thread." },
        owner: OWNER,
        holder: HOLDER,
        account: ACCOUNT_ID,
      },
    },
    ret: {
      type: "map",
      req: ["items"],
      fields: {
        items: { type: "list", items: PUBLISHED_ITEM },
        error: { type: "string", doc: "Set when a thread stopped midway: `items` holds what went out before it." },
      },
    },
    errs: REFUSED,
  },
  remove: {
    doc: "Deletes a published post on the external platform by its remote id.",
    args: { type: "map", req: ["id"], fields: { id: { type: "string" }, owner: OWNER, holder: HOLDER, account: ACCOUNT_ID } },
    errs: REFUSED,
  },
  schedule: {
    doc: "Queues a post or thread on the host to be sent at `runAt` even if the device is offline.",
    args: {
      type: "map",
      req: ["id", "runAt", "posts"],
      fields: {
        id: { type: "string" },
        runAt: { type: "integer", doc: "Milliseconds since 1970." },
        posts: { type: "list", items: POST_IN },
        article: ARTICLE_IN,
        channel: { type: "string" },
        caption: { type: "string" },
        owner: OWNER,
        holder: HOLDER,
        account: ACCOUNT_ID,
      },
    },
    ret: {
      type: "map",
      req: ["id", "runAt"],
      fields: { id: { type: "string" }, runAt: { type: "integer" } },
    },
    errs: REFUSED,
  },
  unschedule: {
    doc: "Cancels a queued scheduled post on the host before it is sent: for one account, or for every account it was queued for.",
    args: { type: "map", req: ["id"], fields: { id: { type: "string" }, holder: HOLDER, account: ACCOUNT_ID } },
  },
  queue: {
    doc: "Lists the caller's scheduled jobs on this platform.",
    ret: { type: "map", req: ["jobs"], fields: { jobs: { type: "list", items: JOB_OUT } } },
  },
  replies: {
    doc: "Reads recent replies and mentions for the caller's account on this platform.",
    args: {
      type: "map",
      fields: {
        postId: { type: "string" },
        limit: { type: "integer" },
        since: { type: "integer", doc: "Return only replies at or after this millisecond timestamp." },
        force: { type: "boolean", doc: "Ask the host to refresh from the platform now instead of reading only the cache." },
        owner: OWNER,
        holder: HOLDER,
        account: ACCOUNT_ID,
      },
    },
    ret: {
      type: "map",
      req: ["items"],
      fields: {
        items: { type: "list", items: REPLY_OUT },
        syncedAt: { type: "integer", doc: "Milliseconds since 1970 when the host last refreshed this account." },
        error: { type: "string", doc: "Latest refresh error from the platform when the cached view is stale." },
      },
    },
    errs: REFUSED,
  },
  reply: {
    doc: "Publishes a reply to `replyToId` on this platform.",
    args: {
      type: "map",
      req: ["replyToId", "text"],
      fields: {
        id: REQUEST_ID,
        replyToId: { type: "string" },
        postId: { type: "string" },
        text: { type: "string" },
        owner: OWNER,
        holder: HOLDER,
        account: ACCOUNT_ID,
      },
    },
    ret: PUBLISHED_ITEM,
    errs: REFUSED,
  },
  keys: {
    doc: "Says which of the city's application credentials for this platform are set, never their values. For coordinators.",
    ret: APP_KEYS,
  },
  key: {
    doc: "Sets one of the city's application credentials for this platform, kept by the host only; an empty key goes back to the host's own. For coordinators; it never answers the key.",
    args: { type: "map", req: ["name", "key"], fields: { name: { type: "string" }, key: { type: "string" } } },
    ret: APP_KEYS,
  },
} as const satisfies Record<string, CallShape>;

function socialService<N extends SocialPlatform>(name: N, doc: string) {
  return service({ $type: "svc", v: 1, name, doc, calls: SOCIAL_CALLS });
}

export const bsky = socialService("bsky", "Bluesky (AT Protocol) publishing, scheduling, and replies for a resident.");
export const farcaster = socialService(
  "farcaster",
  "Farcaster cast publishing, channel selection, scheduling, and replies for a resident.",
);
export const x = service({
  $type: "svc",
  v: 1,
  name: "x",
  doc: "X (Twitter) thread publishing, scheduling, and replies for a resident.",
  calls: {
    ...SOCIAL_CALLS,
    savedraft: {
      doc: "Create a private X Article draft under an explicit account. The request ID is stable across retries.",
      args: {
        type: "map",
        req: ["id", "account", "article"],
        fields: {
          id: REQUEST_ID,
          account: ACCOUNT_ID,
          owner: OWNER,
          holder: HOLDER,
          article: { ...ARTICLE_IN, fields: { ...ARTICLE_IN.fields, cover: MEDIA_IN } },
        },
      },
      ret: { type: "map", req: ["items"], fields: { items: { type: "list", items: PUBLISHED_ITEM } } },
      errs: REFUSED,
    },
  },
} as const);
export const ins = socialService("ins", "Instagram carousel and photo publishing, scheduling, and comment replies for a resident.");
export const fb = socialService("fb", "Facebook Page post and photo publishing, scheduling, and comment replies for a resident.");

export const threads = socialService(
  "threads",
  "Threads post, image and carousel publishing, scheduling, and reply management for a resident.",
);

export const descriptions = { bsky, farcaster, x, ins, fb, threads } as const;
export type SocialDescription = (typeof descriptions)[SocialPlatform];
