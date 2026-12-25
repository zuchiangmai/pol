import { type FieldShape, service } from "@pol/zu";
import { KEY_CALL, STATE_CALL } from "./keyed.ts";

export type DemosThreadState = "idle" | "running" | "waiting_input" | "failed" | "stopped";

export type MessageBlock =
  | { readonly kind: "text"; readonly text: string; readonly interim?: boolean }
  | {
      readonly kind: "steps";
      readonly steps: readonly {
        readonly callId: string;
        readonly tool: string;
        readonly summary: string;
        readonly failed?: boolean;
      }[];
    }
  | {
      readonly kind: "artifact";
      readonly artifactId: string;
      readonly name: string;
      readonly version: number;
      readonly mime: string;
      readonly artifactKind: string;
      readonly description: string;
      readonly sizeBytes: number;
    }
  | {
      readonly kind: "question";
      readonly questionId: string;
      readonly prompt: string;
      readonly options?: readonly string[];
      readonly multiSelect?: boolean;
      readonly status: "pending" | "answered";
      readonly answer?: string;
    }
  | {
      readonly kind: "device_work";
      readonly workId: string;
      readonly connector: string;
      readonly action: string;
      readonly summary: string;
      readonly payloadJson: string;
      readonly status: "pending" | "submitted" | "declined";
    }
  | {
      readonly kind: "bot_message";
      readonly direction: "sent" | "received";
      readonly peerBotId: string;
      readonly peerOwnerDid: string;
      readonly text: string;
    };

export interface DemosThreadMessage {
  readonly seq: number;
  readonly messageId: string;
  readonly threadId: string;
  readonly role: "user" | "bot" | "system";
  readonly authorDid?: string;
  readonly authorBotId?: string;
  readonly createdAt: number;
  readonly blocks: readonly MessageBlock[];
}

export interface DemosThreadSummary {
  readonly threadId: string;
  readonly botId: string;
  readonly ownerDid: string;
  readonly title: string;
  readonly state: DemosThreadState;
  readonly tokens: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosBotSummary {
  readonly botId: string;
  readonly ownerDid: string;
  readonly agentDid: string;
  readonly memoryCount: number;
  readonly routineCount: number;
  readonly skillCount: number;
  readonly updatedAt: number;
}

export interface DemosArtifactSummary {
  readonly artifactId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly name: string;
  readonly version: number;
  readonly artifactKind: string;
  readonly mime: string;
  readonly description: string;
  readonly sizeBytes: number;
  readonly createdAt: number;
}

export interface DemosRoutineSummary {
  readonly id: string;
  readonly ownerDid: string;
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly lastRunAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosDeviceWorkItem {
  readonly workId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly connector: string;
  readonly action: string;
  readonly summary: string;
  readonly payloadJson: string;
  readonly status: "pending" | "submitted" | "declined";
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const THREAD_SUMMARY_SHAPE = {
  type: "map",
  req: ["threadId", "botId", "ownerDid", "title", "state", "tokens", "createdAt", "updatedAt"],
  fields: {
    threadId: { type: "string" },
    botId: { type: "string" },
    ownerDid: { type: "string" },
    title: { type: "string" },
    state: { type: "string", doc: "Thread lifecycle state: idle, running, waiting_input, failed, or stopped." },
    tokens: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const MESSAGE_SHAPE = {
  type: "map",
  req: ["seq", "messageId", "threadId", "role", "createdAt", "blocksJson"],
  fields: {
    seq: { type: "integer" },
    messageId: { type: "string" },
    threadId: { type: "string" },
    role: { type: "string", doc: "Message author role: user, bot, or system." },
    authorDid: { type: "string" },
    authorBotId: { type: "string" },
    createdAt: { type: "integer" },
    blocksJson: { type: "string", doc: "JSON-encoded MessageBlock array." },
  },
} as const satisfies FieldShape;

export const BOT_SHAPE = {
  type: "map",
  req: ["botId", "ownerDid", "agentDid", "memoryCount", "routineCount", "skillCount", "updatedAt"],
  fields: {
    botId: { type: "string" },
    ownerDid: { type: "string" },
    agentDid: { type: "string" },
    memoryCount: { type: "integer" },
    routineCount: { type: "integer" },
    skillCount: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const ARTIFACT_SHAPE = {
  type: "map",
  req: ["artifactId", "threadId", "botId", "name", "version", "artifactKind", "mime", "description", "sizeBytes", "createdAt"],
  fields: {
    artifactId: { type: "string" },
    threadId: { type: "string" },
    botId: { type: "string" },
    name: { type: "string" },
    version: { type: "integer" },
    artifactKind: { type: "string" },
    mime: { type: "string" },
    description: { type: "string" },
    sizeBytes: { type: "integer" },
    createdAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const ROUTINE_SHAPE = {
  type: "map",
  req: ["id", "ownerDid", "botId", "name", "prompt", "enabled", "createdAt", "updatedAt"],
  fields: {
    id: { type: "string" },
    ownerDid: { type: "string" },
    botId: { type: "string" },
    name: { type: "string" },
    prompt: { type: "string" },
    enabled: { type: "boolean" },
    schedule: { type: "string", doc: "Optional cron schedule string." },
    timezone: { type: "string", doc: "Optional IANA timezone identifier." },
    eventType: { type: "string", doc: "Optional external webhook or connector trigger identifier." },
    lastRunAt: { type: "integer" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const DEVICE_WORK_SHAPE = {
  type: "map",
  req: ["workId", "threadId", "botId", "connector", "action", "summary", "payloadJson", "status", "createdAt", "updatedAt"],
  fields: {
    workId: { type: "string" },
    threadId: { type: "string" },
    botId: { type: "string" },
    connector: { type: "string" },
    action: { type: "string" },
    summary: { type: "string" },
    payloadJson: { type: "string" },
    status: { type: "string", doc: "Device task state: pending, submitted, or declined." },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "demos",
  doc: "General-purpose personal and shared agent runtime: threads, bots, versioned artifacts, scheduled routines, and client-signed device work.",
  calls: {
    "threads-list": {
      doc: "Lists agent threads for the caller or an authorized shared scope.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
          limit: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["threads"],
        fields: {
          threads: { type: "list", items: THREAD_SUMMARY_SHAPE },
        },
      },
    },
    "threads-get": {
      doc: "Returns thread summary metadata and structured block messages.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          limit: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["thread", "messages"],
        fields: {
          thread: THREAD_SUMMARY_SHAPE,
          messages: { type: "list", items: MESSAGE_SHAPE },
        },
      },
    },
    "threads-send": {
      doc: "Sends a user message to an existing thread or starts a new thread on a target bot.",
      args: {
        type: "map",
        req: ["text"],
        fields: {
          text: { type: "string" },
          threadId: { type: "string" },
          bot: { type: "string" },
          owner: { type: "string" },
          soul: { type: "string" },
          requestId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    "threads-stop": {
      doc: "Stops an active run on a thread.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    "threads-answer": {
      doc: "Submits an answer to a pending structured question block on a thread.",
      args: {
        type: "map",
        req: ["threadId", "questionId", "answer"],
        fields: {
          threadId: { type: "string" },
          questionId: { type: "string" },
          answer: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
        },
      },
    },
    "threads-subscribe": {
      doc: "Reads or streams incremental thread message updates after a sequence cursor.",
      args: {
        type: "map",
        req: ["threadId"],
        fields: {
          threadId: { type: "string" },
          afterSeq: { type: "integer" },
        },
      },
      ret: {
        type: "map",
        req: ["threadId", "state", "cursor", "messages"],
        fields: {
          threadId: { type: "string" },
          state: { type: "string" },
          cursor: { type: "integer" },
          messages: { type: "list", items: MESSAGE_SHAPE },
        },
      },
    },
    "bots-list": {
      doc: "Lists bots in the caller's personal scope or a shared scope.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bots"],
        fields: {
          bots: { type: "list", items: BOT_SHAPE },
        },
      },
    },
    "bots-get": {
      doc: "Returns bot summary counts, soul instructions, memories, and installed skills.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bot", "soul", "memoriesJson", "skillsJson"],
        fields: {
          bot: BOT_SHAPE,
          soul: { type: "string" },
          memoriesJson: { type: "string" },
          skillsJson: { type: "string" },
        },
      },
    },
    "bots-update": {
      doc: "Updates a bot's soul, memories, or skills, and optionally promotes it into another authorized scope.",
      args: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: { type: "string" },
          owner: { type: "string" },
          soul: { type: "string" },
          memoryOpsJson: { type: "string" },
          skillChangeJson: { type: "string" },
          promoteToOwner: { type: "string" },
          promoteAsBot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: BOT_SHAPE,
        },
      },
    },
    "bots-promote": {
      doc: "Clones and promotes a source bot's soul and skills into a target bot in an authorized target scope.",
      args: {
        type: "map",
        req: ["sourceOwner", "sourceBot", "targetBot"],
        fields: {
          sourceOwner: { type: "string" },
          sourceBot: { type: "string" },
          targetBot: { type: "string" },
          targetOwner: { type: "string" },
          name: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["bot"],
        fields: {
          bot: BOT_SHAPE,
        },
      },
    },
    "artifacts-list": {
      doc: "Lists versioned artifacts produced across threads or by a specific bot.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          threadId: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["artifacts"],
        fields: {
          artifacts: { type: "list", items: ARTIFACT_SHAPE },
        },
      },
    },
    "artifacts-get": {
      doc: "Fetches artifact metadata and optionally inline base64 content and text preview.",
      args: {
        type: "map",
        req: ["artifactId"],
        fields: {
          artifactId: { type: "string" },
          includeContent: { type: "boolean" },
        },
      },
      ret: {
        type: "map",
        req: ["artifact"],
        fields: {
          artifact: ARTIFACT_SHAPE,
          contentBase64: { type: "string" },
          textPreview: { type: "string" },
        },
      },
    },
    "artifacts-content": {
      doc: "Fetches the binary base64 payload and optional text preview of an artifact version.",
      args: {
        type: "map",
        req: ["artifactId"],
        fields: {
          artifactId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["artifactId", "name", "version", "mime", "contentBase64"],
        fields: {
          artifactId: { type: "string" },
          name: { type: "string" },
          version: { type: "integer" },
          mime: { type: "string" },
          contentBase64: { type: "string" },
          textPreview: { type: "string" },
        },
      },
    },
    "routines-list": {
      doc: "Lists scheduled or webhook-triggered routines for an owner and optional bot.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          bot: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["routines"],
        fields: {
          routines: { type: "list", items: ROUTINE_SHAPE },
        },
      },
    },
    "routines-upsert": {
      doc: "Creates or updates a scheduled or event-driven routine on a bot.",
      args: {
        type: "map",
        req: ["bot", "name", "prompt"],
        fields: {
          id: { type: "string" },
          owner: { type: "string" },
          bot: { type: "string" },
          name: { type: "string" },
          prompt: { type: "string" },
          enabled: { type: "boolean" },
          schedule: { type: "string" },
          timezone: { type: "string" },
          eventType: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["routine"],
        fields: {
          routine: ROUTINE_SHAPE,
        },
      },
    },
    "routines-remove": {
      doc: "Removes a routine by identifier.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string" },
          owner: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["removed"],
        fields: {
          removed: { type: "boolean" },
        },
      },
    },
    "devices-pending": {
      doc: "Lists pending client-side device signing or local connector actions awaiting user approval.",
      args: {
        type: "map",
        fields: {
          owner: { type: "string" },
          threadId: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["items"],
        fields: {
          items: { type: "list", items: DEVICE_WORK_SHAPE },
        },
      },
    },
    "devices-submit": {
      doc: "Submits client approval and optional signed payload or declines a pending device work item.",
      args: {
        type: "map",
        req: ["workId", "approve"],
        fields: {
          workId: { type: "string" },
          approve: { type: "boolean" },
          signedPayloadJson: { type: "string" },
        },
      },
      ret: {
        type: "map",
        req: ["item"],
        fields: {
          item: DEVICE_WORK_SHAPE,
        },
      },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});

export const DEMOS_SERVICE = description;
