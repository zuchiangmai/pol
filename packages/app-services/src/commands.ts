import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { PersonalAiConfig, ServiceRow, Services, ServicesModel, SocialAccountState, SourceCard, SourceKey } from "./model.ts";

interface ServicesCommandOps {
  snapshot(): Services;
  readonly choose: ServicesModel["choose"];
  readonly setKey: ServicesModel["setKey"];
  readonly deleteKey: ServicesModel["deleteKey"];
  readonly importEnv: ServicesModel["importEnv"];
  readonly configurePersonalAi?: ServicesModel["configurePersonalAi"];
  readonly clearPersonalAi?: ServicesModel["clearPersonalAi"];
}

interface ServicesCommandArgs {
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

interface ServicesCommandRet {
  readonly status: {
    readonly rows: readonly ServiceRow[];
    readonly cards: readonly SourceCard[];
    readonly loose: readonly SourceKey[];
    readonly social?: readonly SocialAccountState[];
    readonly personalAi?: PersonalAiConfig;
  };
  readonly list: { readonly rows: readonly ServiceRow[] };
  readonly choose: { readonly service: string; readonly source?: string };
  readonly setKey: { readonly name: string; readonly set: boolean };
  readonly deleteKey: { readonly name: string; readonly deleted: boolean };
  readonly importEnv: { readonly imported: number };
  readonly configurePersonalAi: { readonly configured: boolean; readonly baseUrl: string; readonly model: string };
  readonly clearPersonalAi: { readonly cleared: boolean };
}

const wrap = async <T>(fn: () => Promise<T>, nextStep: string): Promise<ActionOutcome<T>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    return { ok: false, error: { ...base, nextStep: base.nextStep ?? nextStep } };
  }
};

const fail = (code: "invalid" | "unavailable", messageKey: string, nextStep: string, field?: string): Promise<ActionOutcome<never>> =>
  Promise.resolve({ ok: false, error: { code, ...(field ? { field } : {}), retryable: false, messageKey, nextStep } });

const { object: obj, optional: opt, string: str, text: txt } = s;

export function servicesCommands(ops: ServicesCommandOps) {
  return defineCommands<ServicesCommandArgs, ServicesCommandRet>({
    status: {
      doc: "Service providers, keys, and personal AI.",
      effect: "read",
      run: () => wrap(async () => ops.snapshot(), "Retry."),
    },
    list: {
      doc: "List services.",
      effect: "read",
      args: obj({ service: opt(str(64)) }),
      run: ({ service }) =>
        wrap(async () => {
          const all = ops.snapshot().rows;
          const q = service?.trim();
          return { rows: q ? all.filter((r) => r.name === q) : all };
        }, "Retry."),
    },
    choose: {
      doc: "Choose service source.",
      effect: "write",
      args: obj({ service: txt(64), source: opt(str(128)) }),
      run: ({ service, source }) => {
        const clean = service.trim();
        if (!clean) return fail("invalid", "Service name is required.", "Run services.list.", "service");
        const picked = source?.trim() || undefined;
        return wrap(async () => {
          await ops.choose(clean, picked);
          return picked ? { service: clean, source: picked } : { service: clean };
        }, "Run services.list.");
      },
    },
    setKey: {
      doc: "Save local key.",
      effect: "write",
      args: obj({ name: txt(128), value: str(10_000) }),
      run: ({ name, value }) =>
        wrap(async () => {
          const n = name.trim();
          await ops.setKey(n, value);
          return { name: n, set: true };
        }, "Retry."),
    },
    deleteKey: {
      doc: "Delete local key.",
      effect: "write",
      args: obj({ name: txt(128) }),
      run: ({ name }) =>
        wrap(async () => {
          const n = name.trim();
          await ops.deleteKey(n);
          return { name: n, deleted: true };
        }, "Retry."),
    },
    importEnv: {
      doc: "Import .env pairs.",
      effect: "write",
      args: obj({ text: str(100_000) }),
      run: ({ text }) => wrap(async () => ({ imported: await ops.importEnv(text) }), "Check .env."),
    },
    configurePersonalAi: {
      doc: "Configure personal AI.",
      effect: "write",
      args: obj({ label: str(120), baseUrl: txt(512), model: txt(128), key: opt(str(2048)), activate: opt(s.boolean()) }),
      run: (args) => {
        const fn = ops.configurePersonalAi;
        if (!fn) return fail("unavailable", "The city doesn’t offer this.", "Unsupported.");
        const baseUrl = args.baseUrl.trim();
        const model = args.model.trim();
        try {
          new URL(baseUrl);
        } catch {
          return fail("invalid", "Enter a valid http:// or https:// address.", "Pass valid URL.", "baseUrl");
        }
        if (!model) return fail("invalid", "Enter a model name.", "Pass model.", "model");
        return wrap(async () => {
          await fn(args);
          return { configured: true, baseUrl, model };
        }, "Retry.");
      },
    },
    clearPersonalAi: {
      doc: "Remove personal AI.",
      effect: "write",
      run: () => {
        const fn = ops.clearPersonalAi;
        if (!fn) return fail("unavailable", "The city doesn’t offer this.", "Unsupported.");
        return wrap(async () => {
          await fn();
          return { cleared: true };
        }, "Retry.");
      },
    },
  });
}

export type ServicesCommands = ReturnType<typeof servicesCommands>;
