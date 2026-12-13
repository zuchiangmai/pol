import { service } from "@pol/zu";

const KV_PAIR = {
  type: "map",
  req: ["key", "value"],
  fields: {
    key: { type: "string" },
    value: { type: "string" },
  },
} as const;

const TRANSLATION_PAIR = {
  type: "map",
  req: ["source", "target"],
  fields: {
    source: { type: "string" },
    target: { type: "string" },
  },
} as const;

const GRANT_QUOTA_ITEM = {
  type: "map",
  req: ["id", "by", "key", "at", "micros", "usedMicros", "leftMicros", "until"],
  fields: {
    id: { type: "string" },
    by: { type: "string" },
    key: { type: "string" },
    at: { type: "integer" },
    micros: { type: "integer" },
    usedMicros: { type: "integer" },
    leftMicros: { type: "integer" },
    until: { type: "integer" },
  },
} as const;

const RECIPIENT_USAGE_ITEM = {
  type: "map",
  req: [
    "did",
    "grantTotalMicros",
    "grantUsedMicros",
    "grantLeftMicros",
    "monthlyUsedMicros",
    "liveSeconds",
    "liveMicros",
    "asyncSeconds",
    "asyncMicros",
    "aiCalls",
    "openLanes",
    "lastUsedAt",
  ],
  fields: {
    did: { type: "string" },
    grantTotalMicros: { type: "integer" },
    grantUsedMicros: { type: "integer" },
    grantLeftMicros: { type: "integer" },
    monthlyUsedMicros: { type: "integer" },
    liveSeconds: { type: "integer" },
    liveMicros: { type: "integer" },
    asyncSeconds: { type: "integer" },
    asyncMicros: { type: "integer" },
    aiCalls: { type: "integer" },
    aiMicros: { type: "integer" },
    openLanes: { type: "integer" },
    lastUsedAt: { type: "integer" },
  },
} as const;

export const description = service({
  $type: "svc",
  v: 1,
  name: "zutalk",
  doc: "Live caption temporary keys, whole-recording transcription, and bounded transcript translation and titles for ZuTalk.",
  calls: {
    quota: {
      doc: "Reads the caller's remaining monthly and granted quota plus service usage in this city.",
      args: { type: "map", fields: {} },
      ret: {
        type: "map",
        req: ["left", "sonioxUsed", "sonioxLimit", "aiUsed", "aiLimit", "resetsAt", "sttReady", "aiReady"],
        fields: {
          left: { type: "integer", doc: "Remaining allowance in micro-dollars across resident monthly base and active grants." },
          isResident: { type: "boolean" },
          microsPerSecond: { type: "integer" },
          asyncMicrosPerSecond: { type: "integer" },
          maxAsyncPerUser: { type: "integer" },
          monthlyLimit: { type: "integer" },
          monthlyUsed: { type: "integer" },
          monthlyLeft: { type: "integer" },
          monthResetsAt: { type: "integer", doc: "UTC start of next calendar month in epoch milliseconds." },
          grantTotal: { type: "integer" },
          grantUsed: { type: "integer" },
          grantLeft: { type: "integer" },
          grants: { type: "list", items: GRANT_QUOTA_ITEM },
          sonioxUsed: { type: "integer" },
          sonioxLimit: { type: "integer" },
          aiUsed: { type: "integer" },
          aiLimit: { type: "integer" },
          resetsAt: { type: "integer", doc: "UTC midnight epoch milliseconds when daily counters reset." },
          sttReady: { type: "boolean" },
          aiReady: { type: "boolean" },
        },
      },
    },
    overview: {
      doc: "Reads city-wide monthly ZuTalk consumption and per-recipient quota usage for coordinators.",
      args: { type: "map", fields: {} },
      ret: {
        type: "map",
        req: [
          "sttReady",
          "aiReady",
          "residentMonthlyMicros",
          "microsPerSecond",
          "asyncMicrosPerSecond",
          "monthResetsAt",
          "monthLiveSeconds",
          "monthLiveMicros",
          "monthAsyncSeconds",
          "monthAsyncMicros",
          "monthAiCalls",
          "monthActiveUsers",
          "openLanes",
          "maxOpenLanes",
          "recipientUsage",
        ],
        fields: {
          sttReady: { type: "boolean" },
          aiReady: { type: "boolean" },
          residentMonthlyMicros: { type: "integer" },
          microsPerSecond: { type: "integer" },
          asyncMicrosPerSecond: { type: "integer" },
          monthResetsAt: { type: "integer" },
          monthLiveSeconds: { type: "integer" },
          monthLiveMicros: { type: "integer" },
          monthAsyncSeconds: { type: "integer" },
          monthAsyncMicros: { type: "integer" },
          monthAiCalls: { type: "integer" },
          monthAiMicros: { type: "integer" },
          monthActiveUsers: { type: "integer" },
          openLanes: { type: "integer" },
          maxOpenLanes: { type: "integer" },
          recipientUsage: { type: "list", items: RECIPIENT_USAGE_ITEM },
        },
      },
    },
    live: {
      doc: "Reserves or extends a realtime caption session and mints single-use Soniox WebSocket keys.",
      args: {
        type: "map",
        fields: {
          session: { type: "string", doc: "Open session id when reconnecting or rolling over a key." },
          lanes: { type: "integer", doc: "Number of concurrent caption lanes in this recording (1..4)." },
          count: { type: "integer", doc: "Number of single-use WebSocket keys requested now (1..4)." },
          warm: { type: "boolean", doc: "Reserves a short pre-warm window when true." },
        },
      },
      ret: {
        type: "map",
        req: ["session", "keys", "sessionCapS", "left", "sonioxUsed", "sonioxLimit", "aiUsed", "aiLimit", "resetsAt"],
        fields: {
          session: { type: "string" },
          keys: { type: "list", items: { type: "string" } },
          sessionCapS: { type: "integer" },
          left: { type: "integer" },
          sonioxUsed: { type: "integer" },
          sonioxLimit: { type: "integer" },
          aiUsed: { type: "integer" },
          aiLimit: { type: "integer" },
          resetsAt: { type: "integer" },
        },
      },
      errs: {
        quota: "No quota remains for live captions.",
        gone: "No open live session of yours has this id.",
      },
    },
    settle: {
      doc: "Settles an open realtime caption session at its recorded lane-seconds and releases unused reservation.",
      args: {
        type: "map",
        req: ["session", "usedSeconds"],
        fields: {
          session: { type: "string" },
          usedSeconds: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["left", "alreadyClosed"],
        fields: {
          left: { type: "integer" },
          alreadyClosed: { type: "boolean" },
        },
      },
      errs: {
        gone: "No live session of yours has this id.",
      },
    },
    upload: {
      doc: "Streams WAV chunks of a recording for whole-session transcription and starts work on the final chunk.",
      args: {
        type: "map",
        req: ["chunk", "done"],
        fields: {
          job: { type: "string" },
          key: { type: "string", doc: "Private 32-byte intent key as lowercase hex. Repeat on every chunk and poll, including retries." },
          chunk: { type: "bytes" },
          done: { type: "boolean" },
          model: { type: "string" },
          spoken: { type: "list", items: { type: "string" } },
          strictHints: { type: "boolean" },
          topic: { type: "string" },
          terms: { type: "list", items: { type: "string" } },
          general: { type: "list", items: KV_PAIR },
          text: { type: "string" },
          pairs: { type: "list", items: TRANSLATION_PAIR },
        },
      },
      ret: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
          reused: { type: "boolean", doc: "Stop sending chunks and poll this previously submitted job." },
        },
      },
      errs: {
        gone: "No open upload of yours has this id.",
        quota: "No quota remains for transcription.",
      },
    },
    job: {
      doc: "Polls a whole-session transcription job started by upload.",
      args: {
        type: "map",
        req: ["job"],
        fields: {
          job: { type: "string" },
          key: { type: "string", doc: "Original upload key for a keyed job." },
        },
      },
      ret: {
        type: "map",
        req: ["done"],
        fields: {
          done: { type: "boolean" },
          failed: { type: "string" },
          model: { type: "string" },
          tokens: {
            type: "list",
            items: {
              type: "map",
              req: ["text", "startMs", "endMs"],
              fields: {
                text: { type: "string" },
                startMs: { type: "integer" },
                endMs: { type: "integer" },
                speaker: { type: "string" },
                language: { type: "string" },
              },
            },
          },
        },
      },
      errs: {
        gone: "The host knows no such transcription job.",
      },
    },
    titles: {
      doc: "Generates concise recording titles and timestamped topic tags under a server-owned prompt.",
      args: {
        type: "map",
        req: ["excerpt", "maxMs"],
        fields: {
          spoken: { type: "list", items: { type: "string" } },
          topicHint: { type: "string" },
          excerpt: { type: "string" },
          maxMs: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["titles", "tags", "model"],
        fields: {
          titles: { type: "list", items: { type: "string" } },
          tags: {
            type: "list",
            items: {
              type: "map",
              req: ["label", "atMs"],
              fields: {
                label: { type: "string" },
                atMs: { type: "integer" },
              },
            },
          },
          model: { type: "string" },
        },
      },
      errs: {
        quota: "No quota remains for AI titles.",
      },
    },
    translate: {
      doc: "Translates a bounded batch of transcript lines into target languages under a server-owned prompt.",
      args: {
        type: "map",
        req: ["into", "lines"],
        fields: {
          into: { type: "list", items: { type: "string" } },
          topic: { type: "string" },
          terms: {
            type: "list",
            items: {
              type: "map",
              req: ["said", "written"],
              fields: {
                said: { type: "string" },
                written: { type: "any" },
              },
            },
          },
          general: { type: "list", items: KV_PAIR },
          background: { type: "string" },
          pairs: { type: "list", items: TRANSLATION_PAIR },
          before: {
            type: "list",
            items: {
              type: "map",
              req: ["speaker", "lang", "text"],
              fields: {
                speaker: { type: "string" },
                lang: { type: "string" },
                text: { type: "string" },
              },
            },
          },
          lines: {
            type: "list",
            items: {
              type: "map",
              req: ["id", "speaker", "lang", "text"],
              fields: {
                id: { type: "integer" },
                speaker: { type: "string" },
                lang: { type: "string" },
                text: { type: "string" },
              },
            },
          },
        },
      },
      ret: {
        type: "map",
        req: ["model", "answers"],
        fields: {
          model: { type: "string" },
          answers: {
            type: "list",
            items: {
              type: "map",
              req: ["id", "unclear", "facts", "to"],
              fields: {
                id: { type: "integer" },
                unclear: { type: "boolean" },
                facts: { type: "list", items: { type: "string" } },
                to: { type: "any" },
              },
            },
          },
        },
      },
      errs: {
        quota: "No quota remains for translation.",
      },
    },
  },
});
