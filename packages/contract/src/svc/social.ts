// Social publishing and reply services (bsky, farcaster, x, ins) shared by
// host providers (@pol/svc-social), device settings (@pol/app-services), and
// the publishing workshop app (@pol-market/post). Each platform has its own
// service name so the device's ServiceTable can keep all four active at once
// while sharing one typed call contract.

import { type CallShape, type FieldShape, service } from "@pol/zu";

export const SOCIAL_PLATFORMS = ["bsky", "farcaster", "x", "ins"] as const;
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
    status: { type: "string", doc: "queued, sent, or failed." },
    url: { type: "string" },
    error: { type: "string" },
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
  },
} as const satisfies FieldShape;

const REFUSED = { refused: "The external platform did not accept the request; text says why." } as const;

const SOCIAL_CALLS = {
  state: {
    doc: "Whether the caller is signed in on this platform, as whom, and how many scheduled posts wait.",
    ret: {
      type: "map",
      req: ["on", "broken", "authKind", "queued"],
      fields: {
        on: { type: "boolean" },
        broken: { type: "boolean" },
        authKind: { type: "string", doc: "oauth, password, or signer." },
        queued: { type: "integer" },
        account: ACCOUNT,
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
      },
    },
    ret: { type: "map", req: ["account"], fields: { account: ACCOUNT } },
    errs: REFUSED,
  },
  logout: {
    doc: "Signs the caller out on this platform and removes their stored token and pending schedule.",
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
      },
    },
    ret: {
      type: "map",
      req: ["items"],
      fields: { items: { type: "list", items: PUBLISHED_ITEM } },
    },
    errs: REFUSED,
  },
  remove: {
    doc: "Deletes a published post on the external platform by its remote id.",
    args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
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
    doc: "Cancels a queued scheduled post on the host before it is sent.",
    args: { type: "map", req: ["id"], fields: { id: { type: "string" } } },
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
      },
    },
    ret: { type: "map", req: ["items"], fields: { items: { type: "list", items: REPLY_OUT } } },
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
      },
    },
    ret: PUBLISHED_ITEM,
    errs: REFUSED,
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
