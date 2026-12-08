import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, refused, s } from "@pol/app-kit";
import type { Manifest } from "@pol/device";
import { type Change, type Code, type Details, type NewApp, type Push, type PushApp, SUMMARY_MAX } from "./model.ts";

export interface PushCommandOps {
  snapshot(): Push;
  ready?(): Promise<void>;
  inspect(file: { readonly name: string; readonly size: number; readonly text: string }): Promise<Code>;
  publish(app: NewApp): Promise<string>;
  release(id: string, change: Change): Promise<void>;
  withdraw(id: string, ok: boolean): Promise<void>;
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

const serPushApp = ({ id, name, status, pending, first, latest }: PushApp) => ({
  id,
  name,
  title: latest.title,
  summary: latest.summary,
  version: latest.version,
  category: latest.category,
  status,
  pending,
  first,
  updatedAt: latest.at,
});

interface Args {
  readonly list: { readonly status?: PushApp["status"] };
  readonly inspect: { readonly name: string; readonly code?: string; readonly bytes?: Uint8Array };
  readonly publish: MetaIn & { readonly name: string };
  readonly release: MetaIn & { readonly app: string; readonly notes?: string };
  readonly unpublish: { readonly app: string; readonly withdraw?: boolean };
}

interface Ret {
  readonly list: { readonly city: string; readonly resident: boolean; readonly apps: readonly ReturnType<typeof serPushApp>[] };
  readonly inspect: {
    readonly file: string;
    readonly size: number;
    readonly valid: boolean;
    readonly services: readonly string[];
    readonly types: readonly string[];
    readonly manifest?: Manifest;
  };
  readonly publish: { readonly id: string; readonly name: string; readonly version: string };
  readonly release: { readonly id: string; readonly version: string };
  readonly unpublish: { readonly id: string; readonly withdrawn: boolean };
}

const optDoc = (n: number, doc: string) => s.optional(s.doc(s.string(n), doc));
const CODE_REQ = optDoc(2_000_000, "UTF-8 JavaScript bundle source string (required unless bytes is passed)");
const BYTES_REQ = s.optional(
  s.doc(s.bytes(2_000_000), "Base64url-encoded or raw UTF-8 JavaScript bundle bytes (required unless code is passed)"),
);
const T128 = s.text(128);
const APP_REF = s.doc(T128, "Published app ID or short name");
const META_FIELDS = {
  title: s.doc(s.text(80), "Human-readable display title"),
  summary: optDoc(SUMMARY_MAX, "Short one-line summary (up to 40 characters)"),
  category: optDoc(32, "Catalog category label"),
  color: optDoc(32, "App icon accent color token"),
  icon: optDoc(64, "App icon identifier"),
};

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

const badCode = () => refused("invalid", "Code required.", "code", "Pass code or bytes.");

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
  const prep = async (): Promise<Push> => {
    await ops.ready?.();
    return ops.snapshot();
  };
  const find = async (ref: string): Promise<PushApp | undefined> => {
    const q = ref.trim();
    return q ? (await prep()).apps.find((a) => a.id === q || a.name === q) : undefined;
  };
  return defineCommands<Args, Ret>({
    list: {
      doc: "List Workshop apps published by the active identity in the current city.",
      effect: "read",
      args: s.object({
        status: s.optional(
          s.doc(s.oneOf("published", "withdrawn", "takenDown"), "Optional publication status filter (published, withdrawn, or takenDown)"),
        ),
      }),
      async run({ status }) {
        const snap = await prep();
        const apps = (status ? snap.apps.filter((a) => a.status === status) : snap.apps).map(serPushApp);
        return { ok: true, data: { city: snap.city, resident: snap.resident, apps } };
      },
    },
    inspect: {
      doc: "Validate a Workshop app JavaScript bundle from --code or --bytes and extract its manifest, grants, and services.",
      effect: "read",
      args: s.object({
        name: s.doc(T128, "Bundle filename for diagnostics (for example minutes-1.0.0.js)"),
        code: CODE_REQ,
        bytes: BYTES_REQ,
      }),
      async run({ name, code, bytes }) {
        const text = srcOf(code, bytes);
        if (text === undefined) return badCode();
        return runTry(
          async () => {
            const { file, size, manifest } = await ops.inspect({
              name,
              size: bytes ? bytes.byteLength : enc.encode(text).byteLength,
              text,
            });
            return {
              file,
              size,
              valid: !!manifest,
              services: manifest?.services ?? [],
              types: (manifest?.types ?? []).map((t) => t.type),
              ...(manifest ? { manifest } : {}),
            };
          },
          "Pass .js.",
          "code",
        );
      },
    },
    publish: {
      doc: "Publish a new Workshop app bundle to the current city catalog from --code or --bytes.",
      effect: "write",
      confirm: true,
      args: s.object({
        name: s.doc(s.text(64), "Unique lowercase Workshop app short name (slug)"),
        ...META_FIELDS,
        version: s.doc(s.text(64), "Initial release version string (for example 1.0.0)"),
        code: CODE_REQ,
        bytes: BYTES_REQ,
      }),
      async run(a) {
        const code = srcOf(a.code, a.bytes);
        if (code === undefined) return badCode();
        return runTry(
          async () => ({ id: await ops.publish({ ...detailsOf(a), name: a.name, code }), name: a.name, version: a.version.trim() }),
          "Check bundle.",
        );
      },
    },
    release: {
      doc: "Release a new version or updated listing details for an existing published Workshop app.",
      effect: "write",
      confirm: true,
      args: s.object({
        app: APP_REF,
        notes: optDoc(1000, "Optional release notes for this version"),
        ...META_FIELDS,
        version: s.doc(s.text(64), "New release version string (must not duplicate an existing version)"),
        code: optDoc(2_000_000, "Updated UTF-8 JavaScript bundle source string; omit to reuse existing bundle"),
        bytes: s.optional(
          s.doc(s.bytes(2_000_000), "Updated base64url-encoded or raw JavaScript bundle bytes; omit to reuse existing bundle"),
        ),
      }),
      run: (a) =>
        runTry(async () => {
          const hit = await find(a.app);
          const id = hit?.id ?? a.app.trim();
          const code = srcOf(a.code, a.bytes);
          await ops.release(id, { ...detailsOf(a, hit?.latest), notes: a.notes ?? "", ...(code !== undefined ? { code } : {}) });
          return { id, version: a.version.trim() };
        }, "push.list"),
    },
    unpublish: {
      doc: "Withdraw a published Workshop app from the city catalog, or restore it with --withdraw false.",
      effect: "write",
      confirm: true,
      args: s.object({
        app: APP_REF,
        withdraw: s.optional(s.doc(s.boolean(), "True to withdraw the listing (default), false to restore it")),
      }),
      run: ({ app, withdraw = true }) =>
        runTry(
          async () => {
            const id = (await find(app))?.id ?? app.trim();
            await ops.withdraw(id, withdraw);
            return { id, withdrawn: withdraw };
          },
          "push.list",
          "app",
        ),
    },
  });
}

export type PushCommands = ReturnType<typeof pushCommands>;
