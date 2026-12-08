import { defineCommands, refused, s } from "@pol/app-kit";
import type { PersonalAiInput, ServiceRow, Services } from "./model.ts";

interface ServicesCommandOps {
  snapshot(): Services;
  choose(service: string, source: string | undefined): Promise<void>;
  setKey(name: string, value: string): Promise<void>;
  deleteKey(name: string): Promise<void>;
  importEnv(text: string): Promise<number>;
  configurePersonalAi?(input: PersonalAiInput): Promise<void>;
  clearPersonalAi?(): Promise<void>;
}

interface Args {
  readonly status: Readonly<Record<string, never>>;
  readonly list: { readonly service?: string };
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
  readonly status: Services;
  readonly list: { readonly rows: readonly ServiceRow[] };
  readonly choose: { readonly service: string; readonly source?: string };
  readonly setKey: { readonly name: string; readonly set: boolean };
  readonly deleteKey: { readonly name: string; readonly deleted: boolean };
  readonly importEnv: { readonly imported: number };
  readonly configurePersonalAi: { readonly configured: boolean; readonly baseUrl: string; readonly model: string };
  readonly clearPersonalAi: { readonly cleared: boolean };
}

const { object: obj, optional: opt, string: str, text: txt } = s;

export function servicesCommands(ops: ServicesCommandOps) {
  return defineCommands<Args, Ret>(
    {
      status: {
        doc: "Show full service provider status, source cards, local API keys, and personal AI settings.",
        effect: "read",
        async run() {
          return { ok: true as const, data: ops.snapshot() };
        },
      },
      list: {
        doc: "List configured city and personal service providers.",
        effect: "read",
        args: obj({
          service: opt(s.doc(str(64), "Optional service capability name to filter (for example llm or ai)")),
        }),
        async run({ service }) {
          const all = ops.snapshot().rows;
          const q = service?.trim();
          return { ok: true as const, data: { rows: q ? all.filter((r) => r.name === q) : all } };
        },
      },
      choose: {
        doc: "Select the active provider source for a named service capability, or omit source to reset.",
        effect: "write",
        args: obj({
          service: s.doc(txt(64), "Service capability name (for example llm)"),
          source: opt(s.doc(str(128), "Provider source ID to activate; omit or pass empty string to reset")),
        }),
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
        args: obj({
          name: s.doc(txt(128), "Environment key name (for example OPENAI_API_KEY)"),
          value: s.doc(str(10_000), "Secret key or configuration value"),
        }),
        async run({ name, value }) {
          const n = name.trim();
          await ops.setKey(n, value);
          return { ok: true as const, data: { name: n, set: true } };
        },
      },
      deleteKey: {
        doc: "Delete a saved local service API key from this device.",
        effect: "write",
        args: obj({
          name: s.doc(txt(128), "Environment key name to delete"),
        }),
        async run({ name }) {
          const n = name.trim();
          await ops.deleteKey(n);
          return { ok: true as const, data: { name: n, deleted: true } };
        },
      },
      importEnv: {
        doc: "Import one or more KEY=VALUE service credentials from .env text into local device storage.",
        effect: "write",
        args: obj({
          text: s.doc(str(100_000), "Multiline .env text containing KEY=VALUE pairs"),
        }),
        nextStep: "Check .env.",
        async run({ text }) {
          return { ok: true as const, data: { imported: await ops.importEnv(text) } };
        },
      },
      configurePersonalAi: {
        doc: "Configure a personal OpenAI-compatible AI endpoint and model for this device.",
        effect: "write",
        args: obj({
          label: s.doc(str(120), "Display label for the personal AI provider"),
          baseUrl: s.doc(txt(512), "OpenAI-compatible base URL starting with http:// or https://"),
          model: s.doc(txt(128), "Default model identifier (for example qwen3:8b)"),
          key: opt(s.doc(str(2048), "Optional API key for the endpoint")),
          activate: opt(s.doc(s.boolean(), "Set true to immediately select this personal AI provider")),
        }),
        async run(args) {
          const fn = ops.configurePersonalAi;
          if (!fn) return refused("unavailable", "The city doesn’t offer this.", undefined, "Unsupported.");
          const baseUrl = args.baseUrl.trim();
          const model = args.model.trim();
          if (!URL.canParse(baseUrl)) return refused("invalid", "Enter a valid http:// or https:// address.", "baseUrl", "Pass valid URL.");
          if (!model) return refused("invalid", "Enter a model name.", "model", "Pass model.");
          await fn(args);
          return { ok: true as const, data: { configured: true, baseUrl, model } };
        },
      },
      clearPersonalAi: {
        doc: "Remove the configured personal AI endpoint and credentials from this device.",
        effect: "write",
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
