import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, refused, type Schema, s } from "@pol/app-kit";
import type { Manifest } from "@pol/device";
import { type Change, type Code, type Details, type NewApp, type Push, type PushApp, SUMMARY_MAX } from "./model.ts";

export interface PushCommandOps {
  snapshot(): Push;
  ready?(): Promise<void>;
  inspect(file: {
    readonly name: string;
    readonly size: number;
    readonly text: string;
    readonly chunks?: Readonly<Record<string, string>>;
  }): Promise<Code>;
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
  readonly chunks?: Readonly<Record<string, string>>;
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
  readonly list: { readonly status?: PushApp["status"]; readonly limit?: number; readonly cursor?: string };
  readonly inspect: {
    readonly name: string;
    readonly code?: string;
    readonly bytes?: Uint8Array;
    readonly chunks?: Readonly<Record<string, string>>;
    readonly limit?: number;
    readonly cursor?: string;
  };
  readonly publish: MetaIn & { readonly name: string };
  readonly release: MetaIn & { readonly app: string; readonly notes?: string };
  readonly unpublish: { readonly app: string; readonly withdraw?: boolean };
}

interface Ret {
  readonly list: {
    readonly city: string;
    readonly resident: boolean;
    readonly apps: readonly ReturnType<typeof serPushApp>[];
    readonly nextCursor?: string;
  };
  readonly inspect: {
    readonly file: string;
    readonly size: number;
    readonly valid: boolean;
    readonly services: readonly string[];
    readonly types: readonly string[];
    readonly manifest?: Manifest;
    readonly nextCursor?: string;
  };
  readonly publish: { readonly id: string; readonly name: string; readonly version: string };
  readonly release: { readonly id: string; readonly version: string };
  readonly unpublish: { readonly id: string; readonly withdrawn: boolean };
}

const optDoc = (n: number, doc: string) => s.optional(s.doc(s.string(n), doc));
const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));
const CODE_REQ = optDoc(2_000_000, "UTF-8 JavaScript bundle source string (required unless bytes is passed)");
const BYTES_REQ = s.optional(
  s.doc(s.bytes(2_000_000), "Base64url-encoded or raw UTF-8 JavaScript bundle bytes (required unless code is passed)"),
);
const CHUNKS_OPT = s.optional(
  s.doc(s.record(s.string(2_000_000)), "Optional map of relative chunk paths (./chunk.js) to UTF-8 JavaScript source"),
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

const anyValueSchema: Schema<unknown> = {
  is: (value: unknown): value is unknown => value !== undefined,
  field: { type: "any" },
};

const pushAppSchema = s.object({
  id: s.string(),
  name: s.string(),
  title: s.string(),
  summary: s.string(),
  version: s.string(),
  category: s.string(),
  status: s.oneOf("published", "withdrawn", "takenDown"),
  pending: s.boolean(),
  first: s.int(),
  updatedAt: s.int(),
});

const manifestTypeSchema = s.object({
  type: s.string(),
  word: s.string(),
  reach: s.string(),
  growth: s.string(),
  sign: s.optional(s.string()),
  key: s.optional(s.string()),
});

const manifestSchema = s.object({
  services: s.array(s.string()),
  grants: s.record(anyValueSchema),
  types: s.array(manifestTypeSchema),
});

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { items: all };
  let start = 0;
  if (trimmed !== "") {
    const byKey = all.findIndex((item) => keyOf(item) === trimmed);
    if (byKey >= 0) {
      start = byKey + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  const end = start + items.length;
  if (end >= all.length || items.length === 0) return { items };
  const last = items.at(-1);
  const token = last !== undefined ? keyOf(last) : String(end);
  return { items, nextCursor: token !== "" ? token : String(end) };
}

function multiPageWindow(
  lengths: readonly number[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly active: boolean; readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { active: false, start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    active: true,
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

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
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        city: s.string(),
        resident: s.boolean(),
        apps: s.array(pushAppSchema),
        nextCursor: s.optional(s.string()),
      }),
      async run({ status, limit, cursor }) {
        const snap = await prep();
        const all = (status ? snap.apps.filter((a) => a.status === status) : snap.apps).map(serPushApp);
        const page = paginateItems(all, limit, cursor, (a) => a.id);
        return {
          ok: true,
          data: {
            city: snap.city,
            resident: snap.resident,
            apps: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    inspect: {
      doc: "Validate a Workshop app JavaScript bundle from --code or --bytes and extract its manifest, grants, and services.",
      effect: "read",
      args: s.object({
        name: s.doc(T128, "Bundle filename for diagnostics (for example minutes-1.0.0.js)"),
        code: CODE_REQ,
        bytes: BYTES_REQ,
        chunks: CHUNKS_OPT,
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        file: s.string(),
        size: s.int(),
        valid: s.boolean(),
        services: s.array(s.string()),
        types: s.array(s.string()),
        manifest: s.optional(manifestSchema),
        nextCursor: s.optional(s.string()),
      }),
      async run({ name, code, bytes, chunks, limit, cursor }) {
        const text = srcOf(code, bytes);
        if (text === undefined) return badCode();
        return runTry(
          async () => {
            const { file, size, manifest } = await ops.inspect({
              name,
              size: bytes ? bytes.byteLength : enc.encode(text).byteLength,
              text,
              ...(chunks ? { chunks } : {}),
            });
            const allServices = manifest?.services ?? [];
            const allTypes = (manifest?.types ?? []).map((t) => t.type);
            const win = multiPageWindow([allServices.length, allTypes.length], limit, cursor);
            return {
              file,
              size,
              valid: !!manifest,
              services: win.active ? allServices.slice(win.start, win.end) : allServices,
              types: win.active ? allTypes.slice(win.start, win.end) : allTypes,
              ...(manifest ? { manifest } : {}),
              ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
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
        chunks: CHUNKS_OPT,
      }),
      ret: s.object({
        id: s.string(),
        name: s.string(),
        version: s.string(),
      }),
      async run(a) {
        const code = srcOf(a.code, a.bytes);
        if (code === undefined) return badCode();
        return runTry(
          async () => ({
            id: await ops.publish({ ...detailsOf(a), name: a.name, code, ...(a.chunks ? { chunks: a.chunks } : {}) }),
            name: a.name,
            version: a.version.trim(),
          }),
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
        chunks: CHUNKS_OPT,
      }),
      ret: s.object({
        id: s.string(),
        version: s.string(),
      }),
      run: (a) =>
        runTry(async () => {
          const hit = await find(a.app);
          const id = hit?.id ?? a.app.trim();
          const code = srcOf(a.code, a.bytes);
          await ops.release(id, {
            ...detailsOf(a, hit?.latest),
            notes: a.notes ?? "",
            ...(code !== undefined ? { code } : {}),
            ...(a.chunks !== undefined ? { chunks: a.chunks } : {}),
          });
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
      ret: s.object({
        id: s.string(),
        withdrawn: s.boolean(),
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
