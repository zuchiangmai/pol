import { type CallShape, type FieldShape, service } from "@pol/zu";

export const ECHO_CHANNELS = [
  "bsky",
  "hn",
  "github",
  "mastodon",
  "reddit",
  "farcaster",
  "x",
  "ins",
  "youtube",
  "xhs",
  "wx",
  "weibo",
  "bili",
  "douyin",
  "zhihu",
  "brave",
  "tavily",
  "exa",
  "bocha",
  "sogou",
] as const;
export type EchoChannelId = (typeof ECHO_CHANNELS)[number];

export const ECHO_PROVIDERS = [
  "twitterapi",
  "socialdata",
  "neynar",
  "youtube",
  "github",
  "justoneapi",
  "tikhub",
  "zhipu",
  "bocha",
  "brave",
  "tavily",
  "exa",
  "ai",
] as const;
export type EchoProviderId = (typeof ECHO_PROVIDERS)[number];

const METRIC_PAIR = {
  type: "map",
  req: ["kind", "count"],
  fields: {
    kind: { type: "string", doc: "Metric identifier: like, reply, repost, save, quote, star, fork." },
    count: { type: "integer" },
  },
} as const satisfies FieldShape;

const FETCHED_ITEM = {
  type: "map",
  req: ["key", "url", "pf"],
  fields: {
    key: { type: "string", doc: "Canonical mention key (`<pf>:<id>` or normalized URL digest)." },
    url: { type: "string", doc: "Canonicalized HTTP(S) URL." },
    pf: { type: "string", doc: "Platform code such as x, bsky, farcaster, xhs, wx, weibo, bili, youtube, github, web." },
    at: { type: "integer", doc: "Original publish timestamp in milliseconds since 1970, if known." },
    author: { type: "string", doc: "Display name or handle of the author or publication." },
    role: { type: "string", doc: "own, org, or person." },
    title: { type: "string" },
    text: { type: "string", doc: "Excerpt of the content (truncated, never full long-form storage)." },
    quote: { type: "string", doc: "Verbatim evidence substring verified against the source text." },
    q: { type: "string", doc: "Query or seed that matched this item." },
    ai: { type: "string", doc: "Tri-state relevance classification: y, u, or n." },
    stance: { type: "string", doc: "Discussion stance: support, extend, critique, or question." },
    step: { type: "string", doc: "Process stage identifier for event watches." },
    topic: { type: "string", doc: "Viewpoint cluster identifier for event watches." },
    replyTo: { type: "string", doc: "Referenced creator post key for creator watches." },
    metrics: { type: "list", items: METRIC_PAIR },
    views: { type: "integer", doc: "Public read/view/play count when reported by the platform." },
    floor: { type: "boolean", doc: "True when views or metrics represent a censored lower bound such as 100k+." },
    gone: { type: "boolean", doc: "True when a previously known post returned 404 or was removed." },
  },
} as const satisfies FieldShape;

const CHANNEL_STATE = {
  type: "map",
  req: ["id", "group", "free", "on"],
  fields: {
    id: { type: "string" },
    group: { type: "string", doc: "open, global, cn, or web." },
    free: { type: "boolean" },
    on: { type: "boolean", doc: "Whether this channel is currently usable on the host." },
    provider: { type: "string", doc: "Active upstream provider powering this channel, if any." },
  },
} as const satisfies FieldShape;

const PROVIDER_STATE = {
  type: "map",
  req: ["id", "status", "from"],
  fields: {
    id: { type: "string" },
    status: { type: "string", doc: "ok, missing, or invalid." },
    from: { type: "string", doc: "city, host, or empty string when missing." },
  },
} as const satisfies FieldShape;

const CAPS_SHAPE = {
  type: "map",
  req: ["run", "month"],
  fields: {
    run: { type: "integer", doc: "Hard call ceiling per discovery run." },
    month: { type: "integer", doc: "Hard call ceiling across the city per calendar month." },
  },
} as const satisfies FieldShape;

const USAGE_SHAPE = {
  type: "map",
  req: ["month", "calls"],
  fields: {
    month: { type: "string", doc: "UTC YYYY-MM month key." },
    calls: { type: "integer", doc: "Paid/keyed external calls made this month." },
  },
} as const satisfies FieldShape;

const ACCOUNT_SYNC = {
  type: "map",
  req: ["target", "pf", "handle", "lastSuccess", "count", "coverage"],
  fields: {
    target: { type: "string" },
    pf: { type: "string" },
    handle: { type: "string" },
    lastSuccess: { type: "integer", doc: "Last successful account refresh in epoch milliseconds, or zero when pending." },
    count: { type: "integer", doc: "Verified posts in the last successful account refresh." },
    coverage: { type: "string", doc: "History status, one of pending, recent, backfilling, complete, partial, retry, or paused." },
  },
} as const satisfies FieldShape;

const ACCOUNT_AUDIENCE = {
  type: "map",
  req: ["target", "pf", "handle", "followers", "at", "history"],
  fields: {
    target: { type: "string" },
    pf: { type: "string" },
    handle: { type: "string" },
    followers: { type: "integer", doc: "Exact count from the last verified observation." },
    at: { type: "integer", doc: "Time observed in epoch milliseconds." },
    change: { type: "integer", doc: "Signed difference from the preceding sample. Absent at baseline." },
    history: {
      type: "list",
      doc: "Observed samples in the last 90 days, oldest first.",
      items: { type: "map", req: ["at", "count"], fields: { at: { type: "integer" }, count: { type: "integer" } } },
    },
  },
} as const satisfies FieldShape;

const JOB_CHANNEL = {
  type: "map",
  req: ["id", "status", "found"],
  fields: {
    id: { type: "string" },
    status: { type: "string", doc: "queued, running, done, skipped, or failed." },
    found: { type: "integer" },
    why: { type: "string" },
  },
} as const satisfies FieldShape;

const JOB_SHAPE = {
  type: "map",
  req: ["event", "state", "at", "calls", "max", "found", "kept", "unsure", "excluded", "channels"],
  fields: {
    event: { type: "string" },
    state: { type: "string", doc: "running, judging, done, stopped, or failed." },
    at: { type: "integer" },
    done: { type: "integer" },
    calls: { type: "integer" },
    max: { type: "integer" },
    found: { type: "integer" },
    kept: { type: "integer" },
    unsure: { type: "integer" },
    excluded: { type: "integer" },
    error: { type: "string" },
    channels: { type: "list", items: JOB_CHANNEL },
    items: { type: "list", items: FETCHED_ITEM },
  },
} as const satisfies FieldShape;

const REFUSED = {
  blocked: "The URL points to a private or non-HTTP(S) address.",
  unreachable: "The remote site or platform could not be reached.",
  refused: "The upstream platform rejected the request; text says why.",
} as const;

export const description = service({
  $type: "svc",
  v: 1,
  name: "echo",
  doc: "Event echo link inspection, snapshot revisit, and multi-channel external discovery.",
  calls: {
    state: {
      doc: "Lists available discovery channels, provider key status (never raw keys), and quota usage.",
      ret: {
        type: "map",
        req: ["channels", "providers", "caps", "usage"],
        fields: {
          channels: { type: "list", items: CHANNEL_STATE },
          providers: { type: "list", items: PROVIDER_STATE },
          caps: CAPS_SHAPE,
          usage: USAGE_SHAPE,
          sync: { type: "list", items: ACCOUNT_SYNC },
          audiences: { type: "list", items: ACCOUNT_AUDIENCE },
        },
      },
    },
    key: {
      doc: 'Sets or clears (`key: ""`) a city-owned provider API key on the host. Coordinators only.',
      args: {
        type: "map",
        req: ["provider", "key"],
        fields: {
          provider: { type: "string" },
          key: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["channels", "providers"],
        fields: {
          channels: { type: "list", items: CHANNEL_STATE },
          providers: { type: "list", items: PROVIDER_STATE },
        },
      },
    },
    caps: {
      doc: "Updates city-level per-run and monthly call caps. Coordinators only.",
      args: CAPS_SHAPE,
      ret: {
        type: "map",
        req: ["caps"],
        fields: { caps: CAPS_SHAPE },
      },
    },
    inspect: {
      doc: "Fetches canonical metadata, publish timestamp, and live engagement metrics for a single external URL.",
      args: {
        type: "map",
        req: ["url"],
        fields: {
          url: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["item"],
        fields: { item: FETCHED_ITEM },
      },
      errs: REFUSED,
    },
    snapshot: {
      doc: "Computes the full Echo view snapshot for this city from the host city ledger and host SQLite store.",
      args: {
        type: "map",
        fields: {
          zone: { type: "string", doc: "Optional IANA timezone for event day bucketing." },
        },
      },
      ret: {
        type: "map",
        req: ["snapshot"],
        fields: {
          snapshot: { type: "string", doc: "JSON-serialized Echo host snapshot." },
        },
      },
    },
    putlink: {
      doc: "Inspects and records an external link into the host Echo SQLite store for an authorized target.",
      args: {
        type: "map",
        req: ["target", "url"],
        fields: {
          target: { type: "string" },
          url: { type: "string" },
          accountKey: { type: "string" },
          role: { type: "string" },
          stance: { type: "string" },
          step: { type: "string" },
          topic: { type: "string" },
          replyTo: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["key", "item"],
        fields: {
          key: { type: "string" },
          item: FETCHED_ITEM,
        },
      },
      errs: REFUSED,
    },
    importreels: {
      doc: "Imports dated Instagram Reel play counts into the host Echo SQLite store for an authorized target.",
      args: {
        type: "map",
        req: ["target", "items"],
        fields: {
          target: { type: "string" },
          items: {
            type: "list",
            items: {
              type: "map",
              req: ["key", "plays", "at"],
              fields: {
                key: { type: "string" },
                plays: { type: "integer" },
                at: { type: "integer" },
              },
            },
          },
        },
      },
      ret: {
        type: "map",
        req: ["updated"],
        fields: {
          updated: { type: "integer" },
        },
      },
      errs: REFUSED,
    },
    revisit: {
      doc: "Refreshes engagement snapshots for up to 20 known external mentions by URL and platform.",
      args: {
        type: "map",
        req: ["items"],
        fields: {
          target: { type: "string", doc: "Optional target ID; when provided, persists refreshed snapshots on the host." },
          items: {
            type: "list",
            items: {
              type: "map",
              req: ["key", "url", "pf"],
              fields: {
                key: { type: "string" },
                url: { type: "string" },
                pf: { type: "string" },
              },
            },
          },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: { type: "list", items: FETCHED_ITEM },
          updated: { type: "integer" },
        },
      },
      errs: REFUSED,
    },
    start: {
      doc: "Starts a seeded, budget-capped multi-channel discovery run for an event and signs matched items to the city. Coordinators only.",
      args: {
        type: "map",
        req: ["event", "title", "start", "terms", "accounts", "links", "queries", "channels", "max"],
        fields: {
          event: { type: "string" },
          kind: { type: "string", doc: "Watch kind: event or creator." },
          title: { type: "string" },
          start: { type: "integer" },
          end: { type: "integer" },
          place: { type: "string" },
          about: { type: "string" },
          speakers: { type: "list", items: { type: "string" } },
          terms: { type: "list", items: { type: "string" } },
          exclude: { type: "list", items: { type: "string" } },
          accounts: { type: "list", items: { type: "string" } },
          domains: { type: "list", items: { type: "string" } },
          links: { type: "list", items: { type: "string" } },
          queries: { type: "list", items: { type: "string" } },
          channels: { type: "list", items: { type: "string" } },
          max: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["job"],
        fields: { job: JOB_SHAPE },
      },
      errs: REFUSED,
    },
    job: {
      doc: "Reads the latest or running discovery job state for an event.",
      args: {
        type: "map",
        req: ["event"],
        fields: { event: { type: "string" } },
      },
      ret: {
        type: "map",
        fields: { job: JOB_SHAPE },
      },
    },
    stop: {
      doc: "Requests a running discovery job for an event to stop cleanly. Coordinators only.",
      args: {
        type: "map",
        req: ["event"],
        fields: { event: { type: "string" } },
      },
      ret: {
        type: "map",
        fields: { job: JOB_SHAPE },
      },
    },
  } as const satisfies Record<string, CallShape>,
});
