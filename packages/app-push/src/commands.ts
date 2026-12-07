import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, type Schema, s } from "@pol/app-kit";
import { type Change, type Code, type Details, type NewApp, type Push, type PushApp, SUMMARY_MAX } from "./model.ts";

export interface PushCommandOps {
  snapshot(): Push;
  inspect(file: { readonly name: string; readonly size: number; readonly text: string }): Promise<Code>;
  publish(app: NewApp): Promise<string>;
  release(id: string, change: Change): Promise<void>;
  withdraw(id: string, ok: boolean): Promise<void>;
}

interface PushAppOut {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly status: PushApp["status"];
  readonly pending: boolean;
  readonly first: number;
  readonly updatedAt: number;
}

type MetaIn = {
  readonly title: string;
  readonly summary?: string;
  readonly category?: string;
  readonly version: string;
  readonly color?: string;
  readonly icon?: string;
  readonly code?: string;
  readonly bytes?: Uint8Array;
};

interface Args {
  readonly list: { readonly status?: PushApp["status"] };
  readonly inspect: { readonly name: string; readonly code?: string; readonly bytes?: Uint8Array };
  readonly publish: MetaIn & { readonly name: string };
  readonly release: MetaIn & { readonly app: string; readonly notes?: string };
  readonly unpublish: { readonly app: string; readonly withdraw?: boolean };
}

interface Ret {
  readonly list: { readonly city: string; readonly resident: boolean; readonly apps: readonly PushAppOut[] };
  readonly inspect: {
    readonly file: string;
    readonly size: number;
    readonly valid: boolean;
    readonly services: readonly string[];
    readonly types: readonly string[];
  };
  readonly publish: { readonly id: string; readonly name: string; readonly version: string };
  readonly release: { readonly id: string; readonly version: string };
  readonly unpublish: { readonly id: string; readonly withdrawn: boolean };
}

const opt = (n: number) => s.optional(s.string(n));
const CODE = opt(2_000_000);
const BYTES = s.optional(s.bytes(2_000_000));
const T128 = s.text(128);
const META = {
  title: s.text(80),
  summary: opt(SUMMARY_MAX),
  category: opt(32),
  version: s.text(64),
  color: opt(32),
  icon: opt(64),
  code: CODE,
  bytes: BYTES,
};

const r = <A extends Record<string, unknown>, R>(doc: string, args: Schema<A>, run: (a: A) => Promise<ActionOutcome<R>>) => ({
  doc,
  effect: "read" as const,
  args,
  run,
});
const w = <A extends Record<string, unknown>, R>(
  doc: string,
  args: Schema<A>,
  run: (a: A) => Promise<ActionOutcome<R>>,
  confirm?: true,
) => ({ doc, effect: "write" as const, args, run, ...(confirm ? { confirm } : {}) });

const dec = new TextDecoder();
const enc = new TextEncoder();
const srcOf = (code?: string, bytes?: Uint8Array): string | undefined => code ?? (bytes ? dec.decode(bytes) : undefined);

const detailsOf = (a: MetaIn, l?: PushApp["latest"]): Details => ({
  title: a.title,
  summary: a.summary ?? l?.summary ?? "",
  category: a.category ?? l?.category ?? "工具",
  version: a.version,
  color: a.color ?? l?.color ?? "blue",
  icon: a.icon ?? l?.icon ?? "a-sheet",
});

const badCode = (): ActionOutcome<never> => ({
  ok: false,
  error: { code: "invalid", field: "code", retryable: false, messageKey: "App code is required.", nextStep: "Pass code or bytes." },
});

const pushCode = (raw: string): ActionErrorCode =>
  raw.includes("only residents")
    ? "forbidden"
    : /not published|no app /.test(raw)
      ? "not_found"
      : /already|withdrawn|took /.test(raw)
        ? "conflict"
        : "invalid";

const runTry = async <T>(fn: () => Promise<T>, nextStep: string, field?: string): Promise<ActionOutcome<T>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    const raw = err instanceof Error ? err.message : "";
    const noId = raw === "No identity is unlocked on this device.";
    const pushErr = err instanceof Error && err.name === "PushError";
    return {
      ok: false,
      error: {
        ...base,
        code: noId ? "forbidden" : pushErr ? pushCode(raw) : base.code,
        retryable: pushErr || noId ? false : base.retryable,
        ...(field ? { field } : {}),
        messageKey: noId || pushErr || (raw && base.messageKey === "Something went wrong here.") ? raw : base.messageKey,
        nextStep: base.nextStep ?? nextStep,
      },
    };
  }
};

export function pushCommands(ops: PushCommandOps) {
  const find = (ref: string): PushApp | undefined => {
    const q = ref.trim();
    return q ? ops.snapshot().apps.find((a) => a.id === q || a.name === q) : undefined;
  };
  return defineCommands<Args, Ret>({
    list: r("List apps.", s.object({ status: s.optional(s.oneOf("published", "withdrawn", "takenDown")) }), async ({ status }) => {
      const snap = ops.snapshot();
      const apps = (status ? snap.apps.filter((a) => a.status === status) : snap.apps).map(
        ({ id, name, status: st, pending, first, latest }) => ({
          id,
          name,
          title: latest.title,
          summary: latest.summary,
          version: latest.version,
          category: latest.category,
          status: st,
          pending,
          first,
          updatedAt: latest.at,
        }),
      );
      return { ok: true, data: { city: snap.city, resident: snap.resident, apps } };
    }),
    inspect: r("Inspect bundle.", s.object({ name: T128, code: CODE, bytes: BYTES }), async ({ name, code, bytes }) => {
      const text = srcOf(code, bytes);
      if (text === undefined) return badCode();
      return runTry(
        async () => {
          const { file, size, manifest } = await ops.inspect({ name, size: bytes ? bytes.byteLength : enc.encode(text).byteLength, text });
          return { file, size, valid: !!manifest, services: manifest?.services ?? [], types: (manifest?.types ?? []).map((t) => t.type) };
        },
        "Pass .js bundle.",
        "code",
      );
    }),
    publish: w(
      "Publish app.",
      s.object({ name: s.text(64), ...META }),
      async (a) => {
        const code = srcOf(a.code, a.bytes);
        if (code === undefined) return badCode();
        return runTry(
          async () => ({ id: await ops.publish({ ...detailsOf(a), name: a.name, code }), name: a.name, version: a.version.trim() }),
          "Check bundle.",
        );
      },
      true,
    ),
    release: w(
      "Release update.",
      s.object({ app: T128, notes: opt(1000), ...META }),
      (a) =>
        runTry(async () => {
          const hit = find(a.app);
          const id = hit?.id ?? a.app.trim();
          const code = srcOf(a.code, a.bytes);
          await ops.release(id, { ...detailsOf(a, hit?.latest), notes: a.notes ?? "", ...(code !== undefined ? { code } : {}) });
          return { id, version: a.version.trim() };
        }, "Run push.list."),
      true,
    ),
    unpublish: w(
      "Withdraw app.",
      s.object({ app: T128, withdraw: s.optional(s.boolean()) }),
      ({ app, withdraw = true }) =>
        runTry(
          async () => {
            const id = find(app)?.id ?? app.trim();
            await ops.withdraw(id, withdraw);
            return { id, withdrawn: withdraw };
          },
          "Run push.list.",
          "app",
        ),
      true,
    ),
  });
}

export type PushCommands = ReturnType<typeof pushCommands>;
