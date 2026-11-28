// Social publishing and reply services (bsky, farcaster, x, ins) shared by
// host providers (@pol/svc-social), device settings (@pol/app-services), and
// the publishing workshop app (@pol-market/post). Each platform has its own
// service name so the device's ServiceTable can keep all four active at once
// while sharing one typed call contract.
//
// An account has a holder: the caller ("me") or the city ("city"). A holder may
// keep several accounts on one platform; a call names the one it means by
// `account` (the platform's own id for it) and, for the city's, `owner`.
// Both are optional so a caller with a single account of their own needs neither.

import { type CallShape, type FieldShape, service } from "@pol/zu";

export const SOCIAL_PLATFORMS = ["x", "ins", "bsky", "farcaster"] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];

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

const OWNER = { type: "string", doc: "Whose account: me (the caller, the default) or city." } as const satisfies FieldShape;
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

/**
 * One of the city's application credentials for a platform (zumind 0179): which one, whether it is set, and where
 * it comes from. Never the value.
 */
const APP_KEY = {
  type: "map",
  req: ["name", "key", "from"],
  fields: {
    name: { type: "string", doc: "clientId and clientSecret on x, appId and appSecret on ins, apiKey (Neynar) on farcaster." },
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
        accounts: { type: "list", items: ACCOUNT_STATE, doc: "The caller's own accounts, then the city's the caller may use." },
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
    doc: "Stages an image blob on the host for an upcoming published or scheduled post.",
    args: {
      type: "map",
      req: ["bytes", "mime"],
      fields: {
        bytes: { type: "bytes" },
        mime: { type: "string" },
      },
    },
    ret: {
      type: "map",
      fields: { cid: { type: "string" } },
    },
  },
  publish: {
    doc: "Publishes a single post, a thread, or an Instagram media carousel immediately.",
    args: {
      type: "map",
      req: ["posts"],
      fields: {
        posts: { type: "list", items: POST_IN },
        channel: { type: "string", doc: "Optional channel identifier (e.g. Farcaster channel)." },
        caption: { type: "string", doc: "Merged caption for Instagram carousel posts." },
        replyToId: { type: "string", doc: "Remote id of the parent post when continuing a stopped thread." },
        owner: OWNER,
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
    args: { type: "map", req: ["id"], fields: { id: { type: "string" }, owner: OWNER, account: ACCOUNT_ID } },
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
        channel: { type: "string" },
        caption: { type: "string" },
        owner: OWNER,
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
    args: { type: "map", req: ["id"], fields: { id: { type: "string" }, account: ACCOUNT_ID } },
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
        replyToId: { type: "string" },
        postId: { type: "string" },
        text: { type: "string" },
        owner: OWNER,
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
export const x = socialService("x", "X (Twitter) thread publishing, scheduling, and replies for a resident.");
export const ins = socialService("ins", "Instagram carousel and photo publishing, scheduling, and comment replies for a resident.");

export const descriptions = { bsky, farcaster, x, ins } as const;
export type SocialDescription = (typeof descriptions)[SocialPlatform];
