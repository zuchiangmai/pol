import { actionErrorOf, defineCommands, refused, s } from "@pol/app-kit";
import type { Found, GuideApi, GuideSnapshot } from "./guide.ts";
import type { NameCheck, OutcomeKind } from "./model.ts";

interface UpgradeCommandOps {
  snapshot(): GuideSnapshot;
  readonly readKey: GuideApi["readKey"];
  readonly begin: GuideApi["begin"];
  readonly checkName: GuideApi["checkName"];
  readonly setName: GuideApi["setName"];
}

const stepsOf = (snap: GuideSnapshot) => snap.steps.map((st) => ({ id: st.id, state: st.state, at: st.at }));

const foundOf = (f: Found) => ({
  id: f.id,
  ...(f.name !== undefined ? { name: f.name } : {}),
  ...(f.typed !== undefined ? { typed: f.typed } : {}),
  ...(f.preview
    ? {
        member: f.preview.member,
        records: f.preview.records,
        waiting: f.preview.waiting,
        office: f.preview.office,
        linkState: f.preview.link.state,
      }
    : {}),
});

interface Args {
  readonly status: { readonly limit?: number; readonly cursor?: string };
  readonly inspect: { readonly id?: string; readonly limit?: number; readonly cursor?: string };
  readonly readKey: { readonly text: string };
  readonly migrate: { readonly id: string };
  readonly checkName: { readonly name: string };
  readonly setName: { readonly name: string };
}

interface Ret {
  readonly status: {
    readonly old?: { readonly id: string; readonly name?: string };
    readonly outcome?: OutcomeKind;
    readonly busy: boolean;
    readonly foundCount: number;
    readonly steps: ReturnType<typeof stepsOf>;
    readonly nextCursor?: string;
  };
  readonly inspect: {
    readonly found: readonly ReturnType<typeof foundOf>[];
    readonly steps: ReturnType<typeof stepsOf>;
    readonly nextCursor?: string;
  };
  readonly readKey: { readonly id: string };
  readonly migrate: { readonly started: boolean; readonly id: string; readonly outcome?: OutcomeKind; readonly busy: boolean };
  readonly checkName: { readonly name: string; readonly status: NameCheck };
  readonly setName: { readonly name: string; readonly claimed: boolean };
}

const MAX = Number.MAX_SAFE_INTEGER;
const { object: obj, optional: opt, string: str, text: txt } = s;

const outcomeSchema = s.oneOf("new", "same", "taken", "wait");

const stepSchema = obj({
  id: s.oneOf("identity", "name", "standing", "records", "intake"),
  state: s.oneOf("waiting", "running", "done", "failed", "offline"),
  at: s.int(),
});

const foundSchema = obj({
  id: str(),
  name: opt(str()),
  typed: opt(s.boolean()),
  member: opt(s.boolean()),
  records: opt(s.int()),
  waiting: opt(s.int()),
  office: opt(s.int()),
  linkState: opt(s.oneOf("linked", "refused", "none")),
});

function paginateList<T>(
  all: readonly T[],
  args: { readonly limit?: number; readonly cursor?: string },
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { items: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => keyOf(item) === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + items.length >= all.length) return { items };
  const last = items.at(-1);
  const key = last !== undefined ? keyOf(last) : "";
  const nextCursor = key !== "" && all.filter((item) => keyOf(item) === key).length === 1 ? key : String(start + items.length);
  return { items, nextCursor };
}

export function upgradeCommands(ops: UpgradeCommandOps) {
  return defineCommands<Args, Ret>(
    {
      status: {
        doc: "V0.2 upgrade status.",
        effect: "read",
        args: obj({
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          old: opt(obj({ id: str(), name: opt(str()) })),
          outcome: opt(outcomeSchema),
          busy: s.boolean(),
          foundCount: s.int(),
          steps: s.array(stepSchema, MAX),
          nextCursor: opt(str()),
        }),
        async run(args) {
          const snap = ops.snapshot();
          const page = paginateList(stepsOf(snap), args, (st) => st.id);
          return {
            ok: true as const,
            data: {
              ...(snap.old ? { old: snap.old } : {}),
              ...(snap.outcome !== undefined ? { outcome: snap.outcome } : {}),
              busy: snap.busy,
              foundCount: snap.found?.length ?? 0,
              steps: [...page.items],
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      inspect: {
        doc: "Inspect V0.2 identities.",
        effect: "read",
        args: obj({
          id: opt(s.doc(str(128), "Only show the V0.2 identity with this ID")),
          limit: opt(s.doc(s.int(), "Maximum number of items to return")),
          cursor: opt(s.doc(str(256), "Pagination cursor from a previous call")),
        }),
        ret: obj({
          found: s.array(foundSchema, MAX),
          steps: s.array(stepSchema, MAX),
          nextCursor: opt(str()),
        }),
        async run({ id, limit, cursor }) {
          const snap = ops.snapshot();
          const all = snap.found ?? [];
          const q = id?.trim();
          const foundAll = (q ? all.filter((f) => f.id === q) : all).map(foundOf);
          const stepsAll = stepsOf(snap);
          const raw = cursor?.trim() ?? "";
          if (limit === undefined && raw === "") {
            return { ok: true as const, data: { found: foundAll, steps: stepsAll } };
          }
          const maxLen = Math.max(foundAll.length, stepsAll.length);
          let start = 0;
          if (raw !== "") {
            const idx = foundAll.findIndex((f) => f.id === raw);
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
              found: foundAll.slice(start, end),
              steps: stepsAll.slice(start, end),
              ...(nextCursor !== undefined ? { nextCursor } : {}),
            },
          };
        },
      },
      readKey: {
        doc: "Parse V0.2 recovery key.",
        effect: "write",
        args: obj({ text: s.doc(str(512), "V0.2 recovery key text to check") }),
        ret: obj({ id: str() }),
        nextStep: "Verify key.",
        async run({ text }) {
          const got = await ops.readKey(text);
          if ("id" in got) return { ok: true as const, data: { id: got.id } };
          return refused(
            "invalid",
            got.refused === "empty" ? "Enter your recovery key." : "One character in the recovery key is wrong. Check it.",
            "text",
            "Pass valid sibian-key-1:... key.",
          );
        },
      },
      migrate: {
        doc: "Migrate V0.2 identity to V0.3.",
        effect: "write",
        confirm: true,
        args: obj({ id: s.doc(txt(128), "Identity ID from upgrade.inspect or upgrade.readKey") }),
        ret: obj({
          started: s.boolean(),
          id: str(),
          outcome: opt(outcomeSchema),
          busy: s.boolean(),
        }),
        async run({ id }) {
          try {
            const clean = id.trim();
            await ops.begin(clean);
            const snap = ops.snapshot();
            return {
              ok: true as const,
              data: { started: true, id: clean, ...(snap.outcome !== undefined ? { outcome: snap.outcome } : {}), busy: snap.busy },
            };
          } catch (err) {
            const missing = err instanceof Error && err.message.includes("not on this device");
            const base = actionErrorOf(err);
            return {
              ok: false as const,
              error: {
                ...base,
                ...(missing ? { code: "not_found" as const, field: "id" } : {}),
                nextStep: missing ? "Run upgrade.inspect or upgrade.readKey." : (base.nextStep ?? "Retry."),
              },
            };
          }
        },
      },
      checkName: {
        doc: "Check handle availability.",
        effect: "read",
        args: obj({ name: s.doc(txt(64), "Short handle for the upgraded identity") }),
        ret: obj({ name: str(), status: s.oneOf("free", "taken", "bad", "unknown") }),
        async run({ name }) {
          return { ok: true as const, data: { name: name.trim().toLowerCase(), status: await ops.checkName(name) } };
        },
      },
      setName: {
        doc: "Claim short handle.",
        effect: "write",
        args: obj({ name: s.doc(txt(64), "Short handle for the upgraded identity") }),
        ret: obj({ name: str(), claimed: s.boolean() }),
        nextStep: "Run upgrade.checkName.",
        async run({ name }) {
          await ops.setName(name);
          return { ok: true as const, data: { name: name.trim().toLowerCase(), claimed: true } };
        },
      },
    },
    { nextStep: "Retry." },
  );
}

export type UpgradeCommands = ReturnType<typeof upgradeCommands>;
