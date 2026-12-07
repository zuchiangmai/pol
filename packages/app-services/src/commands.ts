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
        doc: "Service providers, keys, and personal AI.",
        effect: "read",
        async run() {
          return { ok: true as const, data: ops.snapshot() };
        },
      },
      list: {
        doc: "List services.",
        effect: "read",
        args: obj({ service: opt(str(64)) }),
        async run({ service }) {
          const all = ops.snapshot().rows;
          const q = service?.trim();
          return { ok: true as const, data: { rows: q ? all.filter((r) => r.name === q) : all } };
        },
      },
      choose: {
        doc: "Choose service source.",
        effect: "write",
        args: obj({ service: txt(64), source: opt(str(128)) }),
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
        doc: "Save local key.",
        effect: "write",
        args: obj({ name: txt(128), value: str(10_000) }),
        async run({ name, value }) {
          const n = name.trim();
          await ops.setKey(n, value);
          return { ok: true as const, data: { name: n, set: true } };
        },
      },
      deleteKey: {
        doc: "Delete local key.",
        effect: "write",
        args: obj({ name: txt(128) }),
        async run({ name }) {
          const n = name.trim();
          await ops.deleteKey(n);
          return { ok: true as const, data: { name: n, deleted: true } };
        },
      },
      importEnv: {
        doc: "Import .env pairs.",
        effect: "write",
        args: obj({ text: str(100_000) }),
        nextStep: "Check .env.",
        async run({ text }) {
          return { ok: true as const, data: { imported: await ops.importEnv(text) } };
        },
      },
      configurePersonalAi: {
        doc: "Configure personal AI.",
        effect: "write",
        args: obj({ label: str(120), baseUrl: txt(512), model: txt(128), key: opt(str(2048)), activate: opt(s.boolean()) }),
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
        doc: "Remove personal AI.",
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
