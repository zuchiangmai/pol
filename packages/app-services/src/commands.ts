import { defineCommands, refused, s } from "@pol/app-kit";
import { type AiUsage, type AiUsageQuery, aiResult } from "@pol/contract/svc/quota";
import type { PersonalAiInput, ServiceRow, Services } from "./model.ts";

interface ServicesCommandOps {
  snapshot(): Services | Promise<Services>;
  aiUsage?(input: AiUsageQuery): Promise<AiUsage>;
  choose(service: string, source: string | undefined): Promise<void>;
  setKey(name: string, value: string): Promise<void>;
  deleteKey(name: string): Promise<void>;
  importEnv(text: string): Promise<number>;
  configurePersonalAi?(input: PersonalAiInput): Promise<void>;
  clearPersonalAi?(): Promise<void>;
}

interface Args {
  readonly aiUsage: AiUsageQuery;
  readonly status: { readonly limit?: number; readonly cursor?: string };
  readonly list: { readonly service?: string; readonly limit?: number; readonly cursor?: string };
  readonly choose: { readonly service: string; readonly source?: string };
  readonly setKey: { readonly name: string; readonly value: string };
  readonly deleteKey: { readonly name: string };
  readonly importEnv: { readonly text: string };
  readonly configurePersonalAi: {
    readonly label: string;
    readonly baseUrl: string;
    readonly model: string;
    readonly key?: string;
    readonly activate?: boolean;
  };
  readonly clearPersonalAi: Readonly<Record<string, never>>;
}

interface Ret {
  readonly aiUsage: { readonly offered: boolean; readonly usage?: AiUsage };
  readonly status: Services & { readonly nextCursor?: string };
  readonly list: { readonly rows: readonly ServiceRow[]; readonly nextCursor?: string };
  readonly choose: { readonly service: string; readonly source?: string };
  readonly setKey: { readonly name: string; readonly set: boolean };
  readonly deleteKey: { readonly name: string; readonly deleted: boolean };
  readonly importEnv: { readonly imported: number };
  readonly configurePersonalAi: { readonly configured: boolean; readonly baseUrl: string; readonly model: string };
  readonly clearPersonalAi: { readonly cleared: boolean };
}

const MAX = Number.MAX_SAFE_INTEGER;
const writeErrors = { forbidden: "Sign in to save service settings on this device." };
const { object: obj, optional: opt, string: str, text: txt } = s;

const sourceSchema = obj({
  id: str(),
  kind: s.oneOf("city", "local", "app"),
  label: str(),
});

const serviceRowSchema = obj({
  name: str(),
  sources: s.array(sourceSchema, MAX),
  chosen: opt(str()),
  active: opt(str()),
});

const sourceKeySchema = obj({
  name: str(),
  secret: s.boolean(),
  value: opt(str(MAX)),
  set: s.boolean(),
  hosts: s.array(str(), MAX),
});

const sourceCardSchema = obj({
  source: sourceSchema,
  services: s.array(str(), MAX),
  keys: s.array(sourceKeySchema, MAX),
});

const socialAccountSchema = obj({
  platform: s.oneOf("x", "ins", "fb", "threads", "bsky", "farcaster"),
  on: s.boolean(),
  broken: s.boolean(),
  authKind: str(),
  queued: s.int(),
  account: opt(
    obj({
      id: str(),
      handle: str(),
      name: str(),
      avatar: opt(str(2048)),
    }),
  ),
});

const personalAiSchema = obj({
  label: str(),
  baseUrl: str(2048),
  model: str(),
  hasKey: s.boolean(),
});

const serviceDirectorySchema = obj({
  phase: s.oneOf("discovering", "ready", "offline", "unavailable"),
  directoryMode: s.oneOf("authenticated", "anonymous"),
  authState: s.oneOf("anonymous", "authenticating", "authenticated", "unregistered", "auth_failed", "revoked"),
  did: opt(str(512)),
  city: opt(str(512)),
  ownerEpoch: s.int(),
  credentialGeneration: s.int(),
  services: s.array(str(), MAX),
  active: s.record(str()),
  updatedAt: s.int(),
  retryAt: opt(s.int()),
  errorWord: opt(str()),
});

function paginateRows(
  all: readonly ServiceRow[],
  args: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
): { readonly rows: readonly ServiceRow[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { rows: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.name === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const rows = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + rows.length >= all.length) return { rows };
  const last = rows.at(-1)?.name ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.name === last).length === 1 ? last : String(start + rows.length);
  return { rows, nextCursor };
}

export const settingsCommands = [
  "status",
  "list",
  "choose",
  "configurePersonalAi",
  "clearPersonalAi",
  "aiUsage",
  "setKey",
  "importEnv",
  "deleteKey",
] as const satisfies readonly (keyof ReturnType<typeof servicesCommands>)[];

export function servicesCommands(ops: ServicesCommandOps) {
  return defineCommands<Args, Ret>(
    {
      aiUsage: {
        doc: "Read your monthly AI spending by service, purpose, day, task, step or charge.",
        effect: "read",
        args: obj({
          group: opt(s.doc(s.oneOf("service", "purpose", "day", "task", "step", "group", "detail"), "How to group monthly AI charges")),
          task: opt(s.doc(str(2048), "Task ID to filter charges by")),
          month: opt(s.doc(s.int(), "UTC year times 12 plus the zero-based month number")),
          limit: opt(s.doc(s.int(), "Maximum number of usage entries per page")),
          cursor: opt(s.doc(str(2048), "Next page token from the preceding usage query")),
        }),
        ret: {
          type: "map",
          req: ["offered"],
          fields: { offered: { type: "boolean" }, usage: aiResult("ai-usage") },
        },
        nextStep: "Open the city’s Services settings to check availability.",
        async run(input) {
          if (!ops.aiUsage || !(await ops.snapshot()).rows.some((row) => row.name === "quota" && row.active)) {
            return { ok: true, data: { offered: false } };
          }
          return { ok: true, data: { offered: true, usage: await ops.aiUsage(input) } };
        },
      },
      status: {
        doc: "Show full service provider status, source cards, local API keys, and personal AI settings.",
        effect: "read",
        args: obj({
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          rows: s.array(serviceRowSchema, MAX),
          cards: s.array(sourceCardSchema, MAX),
          loose: s.array(sourceKeySchema, MAX),
          social: opt(s.array(socialAccountSchema, MAX)),
          personalAi: opt(personalAiSchema),
          directory: opt(serviceDirectorySchema),
          nextCursor: opt(str()),
        }),
        async run({ limit, cursor }) {
          const snap = await ops.snapshot();
          const raw = cursor?.trim() ?? "";
          if (limit === undefined && raw === "") {
            return { ok: true as const, data: snap };
          }
          const maxLen = Math.max(snap.rows.length, snap.cards.length, snap.loose.length, snap.social?.length ?? 0);
          let start = 0;
          if (raw !== "") {
            const idx = snap.rows.findIndex((r) => r.name === raw);
            if (idx >= 0) {
              start = idx + 1;
            } else {
              const m = /^(?:offset:)?(\d+)$/.exec(raw);
              start = m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
            }
          }
          const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
          const end = cap !== undefined ? start + cap : undefined;
          const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
          return {
            ok: true as const,
            data: {
              rows: snap.rows.slice(start, end),
              cards: snap.cards.slice(start, end),
              loose: snap.loose.slice(start, end),
              ...(snap.social !== undefined ? { social: snap.social.slice(start, end) } : {}),
              ...(snap.personalAi !== undefined ? { personalAi: snap.personalAi } : {}),
              ...(snap.directory !== undefined ? { directory: snap.directory } : {}),
              ...(nextCursor !== undefined ? { nextCursor } : {}),
            },
          };
        },
      },
      list: {
        doc: "List configured city and personal service providers.",
        effect: "read",
        args: obj({
          service: opt(s.doc(str(64), "Optional service capability name to filter (for example llm or ai)")),
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          rows: s.array(serviceRowSchema, MAX),
          nextCursor: opt(str()),
        }),
        async run({ service, limit, cursor }) {
          const all = (await ops.snapshot()).rows;
          const q = service?.trim();
          const filtered = q ? all.filter((r) => r.name === q) : all;
          const page = paginateRows(filtered, { limit, cursor });
          return {
            ok: true as const,
            data: {
              rows: page.rows,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      choose: {
        doc: "Select the active provider source for a named service capability, or omit source to reset.",
        effect: "write",
        errs: writeErrors,
        args: obj({
          service: s.doc(txt(64), "Service capability name (for example llm)"),
          source: opt(s.doc(str(128), "Provider source ID to activate; omit or pass empty string to reset")),
        }),
        ret: obj({ service: str(), source: opt(str()) }),
        nextStep: "Run services.list.",
        async run({ service, source }) {
          const clean = service.trim();
          if (!clean) return refused("invalid", "Service name is required.", "service", "Run services.list.");
          const picked = source?.trim() || undefined;
          await ops.choose(clean, picked);
          return { ok: true as const, data: { service: clean, ...(picked ? { source: picked } : {}) } };
        },
      },
      setKey: {
        doc: "Save or update a local service API key on this device.",
        effect: "write",
        errs: writeErrors,
        args: obj({
          name: s.doc(txt(128), "Environment key name (for example OPENAI_API_KEY)"),
          value: s.doc(str(10_000), "Secret key or configuration value"),
        }),
        ret: obj({ name: str(), set: s.boolean() }),
        async run({ name, value }) {
          const n = name.trim();
          await ops.setKey(n, value);
          return { ok: true as const, data: { name: n, set: true } };
        },
      },
      deleteKey: {
        doc: "Delete a saved local service API key from this device.",
        effect: "write",
        confirm: true,
        errs: writeErrors,
        args: obj({
          name: s.doc(txt(128), "Environment key name to delete"),
        }),
        ret: obj({ name: str(), deleted: s.boolean() }),
        async run({ name }) {
          const n = name.trim();
          await ops.deleteKey(n);
          return { ok: true as const, data: { name: n, deleted: true } };
        },
      },
      importEnv: {
        doc: "Import one or more KEY=VALUE service credentials from .env text into local device storage.",
        effect: "write",
        errs: writeErrors,
        args: obj({
          text: s.doc(str(100_000), "Multiline .env text containing KEY=VALUE pairs"),
        }),
        ret: obj({ imported: s.int() }),
        nextStep: "Check .env.",
        async run({ text }) {
          return { ok: true as const, data: { imported: await ops.importEnv(text) } };
        },
      },
      configurePersonalAi: {
        doc: "Configure a personal OpenAI-compatible AI endpoint and model for this device.",
        effect: "write",
        errs: writeErrors,
        args: obj({
          label: s.doc(str(120), "Display label for the personal AI provider"),
          baseUrl: s.doc(txt(512), "OpenAI-compatible base URL starting with http:// or https://"),
          model: s.doc(txt(128), "Default model identifier (for example qwen3:8b)"),
          key: opt(s.doc(str(2048), "Optional API key for the endpoint")),
          activate: opt(
            s.doc(
              s.boolean(),
              "Set true only when the person explicitly opts in to use this personal key. Omitted or false keeps the city source.",
            ),
          ),
        }),
        ret: obj({ configured: s.boolean(), baseUrl: str(2048), model: str() }),
        async run(args) {
          const fn = ops.configurePersonalAi;
          if (!fn) return refused("unavailable", "The city doesn’t offer this.", undefined, "Unsupported.");
          const baseUrl = args.baseUrl.trim();
          const model = args.model.trim();
          const url = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
          if (!url || !["http:", "https:"].includes(url.protocol)) {
            return refused("invalid", "Enter a valid http:// or https:// address.", "baseUrl", "Pass a valid URL.");
          }
          if (url.username || url.password || url.search || url.hash) {
            return refused(
              "invalid",
              "Enter an HTTP or HTTPS base URL without credentials, query, or fragment.",
              "baseUrl",
              "Pass the endpoint URL and API key separately.",
            );
          }
          if (!model) return refused("invalid", "Enter a model name.", "model", "Pass model.");
          await fn(args);
          return { ok: true as const, data: { configured: true, baseUrl, model } };
        },
      },
      clearPersonalAi: {
        doc: "Remove the configured personal AI endpoint and credentials from this device.",
        effect: "write",
        confirm: true,
        errs: writeErrors,
        ret: obj({ cleared: s.boolean() }),
        async run() {
          const fn = ops.clearPersonalAi;
          if (!fn) return refused("unavailable", "The city doesn’t offer this.", undefined, "Unsupported.");
          await fn();
          return { ok: true as const, data: { cleared: true } };
        },
      },
    },
    { nextStep: "Retry." },
  );
}

export type ServicesCommands = ReturnType<typeof servicesCommands>;
