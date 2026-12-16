import { type Args, type FieldShape, type Ret, retOf, service } from "@pol/zu";

/** The record type of a coordinator's grant: `{ to, service, meter, amount, until }`, signed by a coordinator, to the city. */
export const QUOTA_GRANT_TYPE = "pol/grant";

/** The record type the city signs when a coordinator changes a meter's limits or clears a person's count. */
export const QUOTA_LOG_TYPE = "pol/quota";

const METER = {
  type: "map",
  req: [
    "key",
    "service",
    "id",
    "label",
    "unit",
    "window",
    "perPerson",
    "basePerPerson",
    "overridden",
    "editable",
    "grantType",
    "cityUsed",
    "full",
  ],
  fields: {
    key: { type: "string", doc: "<service>.<id>" },
    service: { type: "string", doc: "The service's name, as zu-svc lists it." },
    id: { type: "string" },
    label: { type: "string", doc: "An English name, for the page to translate." },
    unit: { type: "string", doc: "tokens, seconds, images, posts, shots, calls, bytes or usd-micros; a service may count in another." },
    window: { type: "string", doc: "day (a UTC day), month (a UTC month) or total (never starts again)." },
    perPerson: { type: "integer", doc: "What one person may use in a window before grants." },
    perCity: { type: "integer", doc: "What the whole city may use in a window; absent when there is no limit." },
    basePerPerson: { type: "integer", doc: "perPerson as the code and the deploy layer give it." },
    basePerCity: { type: "integer" },
    overridden: { type: "boolean", doc: "A coordinator changed the limits." },
    editable: { type: "boolean", doc: "Coordinators may change the limits here." },
    grantType: { type: "string", doc: "The record type a grant of this meter is written as: pol/grant, or the service's own." },
    cityUsed: { type: "integer" },
    full: { type: "integer", doc: "People at their limit now." },
    monthMicros: { type: "integer", doc: "Micro-dollars spent this UTC month; absent when the service pays nothing outside." },
    resetsAt: { type: "integer", doc: "When the count starts again, in milliseconds; absent for a total." },
  },
} as const satisfies FieldShape;

const OVERVIEW = {
  type: "map",
  req: ["now", "meters", "grants", "monthMicros"],
  fields: {
    now: { type: "integer", doc: "The host's time, in milliseconds." },
    meters: { type: "list", items: METER, doc: "Every meter the city's services registered." },
    grants: { type: "integer", doc: "Grants active now." },
    monthMicros: { type: "integer", doc: "Micro-dollars all services spent this UTC month." },
  },
} as const satisfies FieldShape;

const GRANT = {
  type: "map",
  req: ["id", "type", "by", "key", "at", "to", "service", "meter", "amount", "until"],
  fields: {
    id: { type: "string", doc: "The CID of the record." },
    type: { type: "string" },
    by: { type: "string", doc: "The coordinator who signed it; only they can revoke it." },
    key: { type: "string" },
    at: { type: "integer" },
    to: { type: "string" },
    service: { type: "string" },
    meter: { type: "string" },
    amount: { type: "integer", doc: "In the meter's unit." },
    until: { type: "integer" },
  },
} as const satisfies FieldShape;

const PERSON = {
  type: "map",
  req: ["did", "resident", "meters", "grants"],
  fields: {
    did: { type: "string" },
    resident: { type: "boolean" },
    meters: {
      type: "list",
      items: {
        type: "map",
        req: ["key", "used", "limit", "granted", "full"],
        fields: {
          key: { type: "string" },
          used: { type: "integer" },
          limit: { type: "integer", doc: "The limit in force and active grants together." },
          granted: { type: "integer", doc: "What active grants add." },
          full: { type: "boolean" },
          monthMicros: { type: "integer" },
        },
      },
    },
    grants: { type: "list", items: GRANT, doc: "Grants to this person, active or ended in the last 30 days." },
  },
} as const satisfies FieldShape;

const PEOPLE = {
  type: "map",
  req: ["people"],
  fields: {
    people: {
      type: "list",
      doc: "Every resident, and everyone else with use, spending or grants this month; most spending first.",
      items: {
        type: "map",
        req: ["did", "resident", "full", "grants", "monthMicros"],
        fields: {
          did: { type: "string" },
          resident: { type: "boolean" },
          full: { type: "list", items: { type: "string" }, doc: "The keys of the meters they are at the limit of." },
          grants: { type: "integer" },
          monthMicros: { type: "integer" },
        },
      },
    },
  },
} as const satisfies FieldShape;

export const AI_BUDGET_ROLES = ["coordinator", "inviter", "curator", "resident"] as const;
export const AI_BUDGET_KEYS = [...AI_BUDGET_ROLES, "default", "total"] as const;
export const AI_BUDGET_MAX_MICROS = 1_000_000_000_000;
/** Services the AI budget prices per unit rather than per token: images, audio seconds, searches, and cloud computer seconds. */
export const AI_UNIT_SERVICES = ["image", "transcription", "search", "sandbox"] as const;
/** A service the AI budget prices per unit. */
export type AiUnitService = (typeof AI_UNIT_SERVICES)[number];

const INTEGER = { type: "integer" } as const;
const TEXT = { type: "string" } as const;
const BOOL = { type: "boolean" } as const;
const MICROS = { type: "integer", doc: "An exact number of millionths of a US dollar." } as const;
const MONTH = { type: "integer", doc: "UTC year times 12 plus the zero-based month number." } as const;
const KEY = {
  type: "string",
  doc: "An account DID (including the city), coordinator, curator, inviter, resident, default, or total.",
} as const;
const SPEND = { spent: MICROS, held: MICROS, pending: MICROS };
const BALANCE = {
  type: "map",
  req: ["spent", "held", "pending"],
  fields: {
    ...SPEND,
    source: { type: "string", doc: "Personal, role, default or service limits." },
    base: MICROS,
    extra: MICROS,
    limit: MICROS,
    available: MICROS,
    cityFull: { type: "boolean", doc: "The shared budget currently blocks new spending. Available refers to the account alone." },
  },
} as const satisfies FieldShape;

const PAGE = {
  month: MONTH,
  group: TEXT,
  cursor: { type: "string", doc: "Use nextCursor from the preceding page with the same filters." },
  limit: { type: "integer", doc: "From 1 through 100, defaults to 25." },
} as const;
const REPORT = {
  now: INTEGER,
  month: MONTH,
  renews: { type: "integer", doc: "The next UTC reset in milliseconds. Balances always refer to the current month." },
  balance: BALANCE,
  groups: {
    type: "list",
    items: {
      type: "map",
      req: ["key", "attempts", "spent", "held", "pending", "failed"],
      fields: {
        key: TEXT,
        attempts: INTEGER,
        ...SPEND,
        failed: { type: "integer", doc: "The part of spent charged for unsuccessful attempts, in microdollars." },
      },
    },
  },
  nextCursor: TEXT,
} as const;
const USAGE = {
  type: "map",
  req: ["now", "month", "renews", "balance", "groups", "entries", "monthSpent"],
  fields: {
    ...REPORT,
    monthSpent: MICROS,
    taskTotal: {
      type: "map",
      doc: "All months for this task and signed-in payer. Entries remain scoped to the requested UTC month.",
      req: ["spent", "held", "pending", "attempts", "unresolved"],
      fields: { ...SPEND, attempts: INTEGER, unresolved: INTEGER },
    },
    entries: {
      type: "list",
      items: {
        type: "map",
        req: ["id", "at", "service", "purpose", "task", "step", "state", "ceiling", "estimated", "failed"],
        fields: {
          id: TEXT,
          at: INTEGER,
          service: TEXT,
          purpose: TEXT,
          task: TEXT,
          taskRef: TEXT,
          bot: TEXT,
          requestBytes: { type: "integer", doc: "Bytes in the request JSON, or in the normalized request for a custom adapter." },
          messageBytes: INTEGER,
          resultBytes: INTEGER,
          definitionBytes: INTEGER,
          imageBytes: INTEGER,
          step: TEXT,
          state: TEXT,
          ceiling: MICROS,
          cost: MICROS,
          estimatedCost: MICROS,
          estimated: BOOL,
          failed: BOOL,
          reason: TEXT,
          input: INTEGER,
          output: INTEGER,
          read: INTEGER,
          write: INTEGER,
          reasoning: INTEGER,
          units: INTEGER,
        },
      },
    },
  },
} as const satisfies FieldShape;
const BUDGETS = {
  type: "map",
  req: ["now", "month", "renews", "key", "revision", "total", "groups", "changes"],
  fields: {
    ...REPORT,
    key: KEY,
    revision: INTEGER,
    amount: MICROS,
    nextAmount: MICROS,
    total: BALANCE,
    changes: {
      type: "list",
      items: {
        type: "map",
        req: ["revision", "by", "at", "starts"],
        fields: {
          revision: INTEGER,
          by: TEXT,
          at: INTEGER,
          starts: INTEGER,
          amount: MICROS,
          previous: MICROS,
          prior: INTEGER,
          reason: TEXT,
        },
      },
    },
  },
} as const satisfies FieldShape;
const CHANGE = {
  type: "map",
  req: ["key", "revision", "month", "currency", "clear", "next"],
  fields: {
    key: KEY,
    revision: INTEGER,
    month: MONTH,
    currency: { type: "string", doc: "USD." },
    amount: MICROS,
    clear: { type: "boolean", doc: "Omit amount only when clearing the setting. Zero pauses new spending." },
    next: { type: "boolean", doc: "Start at the next UTC month instead of now." },
    reason: TEXT,
  },
} as const satisfies FieldShape;
const PREVIEW = {
  type: "map",
  req: ["key", "revision", "month", "starts", "changed", "overridden", "overrides", "paused", "tasks", "conflict", "saved"],
  fields: {
    key: KEY,
    revision: INTEGER,
    month: MONTH,
    starts: INTEGER,
    before: MICROS,
    after: MICROS,
    selfBefore: MICROS,
    selfAfter: MICROS,
    cityBefore: MICROS,
    cityAfter: MICROS,
    effectiveBefore: MICROS,
    effectiveAfter: MICROS,
    sourceAfter: TEXT,
    changed: INTEGER,
    overridden: INTEGER,
    overrides: { type: "list", items: TEXT, doc: "Accounts with an individual setting on this page." },
    paused: INTEGER,
    tasks: { type: "integer", doc: "Tasks with active reservations whose next request would have no budget." },
    pausedTasks: {
      type: "list",
      doc: "Affected accounts and short references on this page, without task content.",
      items: { type: "map", req: ["payer", "ref"], fields: { payer: TEXT, ref: TEXT } },
    },
    nextCursor: TEXT,
    conflict: BOOL,
    saved: BOOL,
  },
} as const satisfies FieldShape;
export const description = service({
  $type: "svc",
  v: 1,
  name: "quota",
  doc: "Personal AI spending for residents. City service limits, accounts and grants for coordinators.",
  calls: {
    "ai-usage": {
      doc: "Read only the authenticated account’s AI spending by service, purpose, day, task, step, group or detail.",
      args: { type: "map", fields: { ...PAGE, task: TEXT } },
      ret: USAGE,
    },
    "ai-budgets": {
      doc: "Read a budget, its history and optional service, purpose, day, payer or historical rule totals. Coordinators only.",
      args: { type: "map", req: ["key"], fields: { ...PAGE, key: KEY } },
      ret: BUDGETS,
    },
    "preview-ai-budget": {
      doc: "Preview changes to account limits and active work. Coordinators only.",
      args: { ...CHANGE, fields: { ...CHANGE.fields, limit: INTEGER, cursor: TEXT } },
      ret: PREVIEW,
    },
    "set-ai-budget": {
      doc: "Change a monthly budget using the reviewed month and revision. Coordinators only.",
      args: CHANGE,
      ret: PREVIEW,
    },
    overview: { doc: "Every meter with its limits, the city's use, people at their limit, and spending this month.", ret: OVERVIEW },
    people: { doc: "Everyone with a count this month, and every resident.", ret: PEOPLE },
    person: {
      doc: "One person's count of every meter, and their active grants. Takes anyone's DID, a visitor's too.",
      args: { type: "map", req: ["did"], fields: { did: { type: "string" } } },
      ret: PERSON,
    },
    "set-limit": {
      doc: "Sets a meter's limits; a limit left out goes back to the code's. Takes effect at once; the city logs it.",
      args: {
        type: "map",
        req: ["meter"],
        fields: { meter: { type: "string" }, perPerson: { type: "integer" }, perCity: { type: "integer" } },
      },
      ret: OVERVIEW,
    },
    reset: {
      doc: "Clears one person's count of the current window, of one meter or of every meter the ledger counts; the city logs it.",
      args: { type: "map", req: ["did"], fields: { did: { type: "string" }, meter: { type: "string" } } },
      ret: PERSON,
    },
  },
});

export type AiUsageQuery = Args<typeof description, "ai-usage">;
export type AiUsage = Ret<typeof description, "ai-usage">;
export type AiBudgetQuery = Args<typeof description, "ai-budgets">;
export type AiBudgets = Ret<typeof description, "ai-budgets">;
export type AiBudgetEdit = Args<typeof description, "set-ai-budget">;
export type AiBudgetPreview = Ret<typeof description, "preview-ai-budget">;
export const aiResult = (call: "ai-usage" | "ai-budgets" | "preview-ai-budget" | "set-ai-budget") =>
  ({ ...retOf(description, call), type: "map" }) as const;
