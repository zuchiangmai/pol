import { type ActionErrorCode, type ActionOutcome, defineCommands, refused, s } from "@pol/app-kit";
import type { Booklet, HeldVisaInvite, Met, Took, VisaPage } from "./model.ts";

interface PassportTaken {
  readonly city: string;
  readonly state: "held" | "guest" | "resident";
  readonly reserved?: string;
}

export type VisaOut = Omit<VisaPage, "about" | "hue" | "busy" | "error" | "from" | "until"> & {
  readonly from?: number;
  readonly until?: number;
};

export interface PassportLookup {
  readonly did: string;
  readonly name: string;
  readonly visas: readonly VisaOut[];
}

type CmdFail = string | { readonly code: ActionErrorCode; readonly message: string } | undefined;

export interface PassportCommandOps {
  booklet(): Booklet;
  held(): HeldVisaInvite | null;
  ready?(): Promise<void>;
  lookup(who: string, city?: string): PassportLookup | undefined;
  code(city?: string): Promise<string>;
  joinWith(code: string): Promise<PassportTaken | { readonly error: string }>;
  claim(city: string, keepHandle?: boolean): Promise<CmdFail>;
  settle(city: string, keepHandle: boolean): Promise<CmdFail>;
  ask(city: string, invitation: string, note?: string): Promise<CmdFail>;
  take(text: string): Promise<Took>;
  leave(city: string): Promise<void>;
  signedIn(): boolean;
}

interface Args {
  readonly show: { readonly who?: string; readonly city?: string; readonly limit?: number; readonly cursor?: string };
  readonly listVisas: { readonly kind?: VisaPage["kind"]; readonly limit?: number; readonly cursor?: string };
  readonly code: { readonly city?: string };
  readonly joinWith: { readonly code: string };
  readonly claimInvite: { readonly city: string; readonly keepHandle?: boolean };
  readonly acceptReserved: { readonly city: string; readonly keepHandle: boolean };
  readonly ask: { readonly city: string; readonly invitation?: string; readonly note?: string };
  readonly take: { readonly text: string };
  readonly leave: { readonly city: string };
}

interface Ret {
  readonly show: {
    readonly holder: { readonly did?: string; readonly name: string };
    readonly visas: readonly VisaOut[];
    readonly held?: HeldVisaInvite;
    readonly nextCursor?: string;
  };
  readonly listVisas: { readonly visas: readonly VisaOut[]; readonly nextCursor?: string };
  readonly code: { readonly code: string };
  readonly joinWith: PassportTaken;
  readonly claimInvite: { readonly city: string; readonly claimed: boolean };
  readonly acceptReserved: { readonly city: string; readonly keepHandle: boolean };
  readonly ask: { readonly city: string; readonly asked: boolean };
  readonly take: { readonly kind: "city" | "met" | "login"; readonly city?: string; readonly code?: string; readonly met?: Met };
  readonly leave: { readonly city: string; readonly left: boolean };
}

const MAX = Number.MAX_SAFE_INTEGER;
const B = s.boolean();
const C128 = s.doc(s.text(128), "City DID, handle, or display name");
const T2K = s.text(2048);

const visaOutSchema = s.object({
  city: s.string(),
  name: s.string(),
  kind: s.oneOf("resident", "past", "held", "waiting", "visit"),
  coordinator: B,
  here: B,
  handle: s.string(),
  from: s.optional(s.int()),
  until: s.optional(s.int()),
  inviter: s.string(),
  admit: s.optional(s.oneOf("open", "manual")),
  closed: s.optional(s.int()),
  offline: B,
  reserved: s.optional(s.string()),
  assigned: s.optional(s.string()),
});

const heldVisaInviteSchema = s.object({
  city: s.string(),
  cityName: s.string(),
  handle: s.string(),
  cardName: s.string(),
  inviter: s.string(),
});

const metSchema = s.object({
  who: s.string(),
  name: s.string(),
  at: s.int(),
  city: s.string(),
  cityName: s.string(),
  standing: s.oneOf("resident", "coordinator", "not", "unknown", ""),
});

function paginateVisas(
  all: readonly VisaOut[],
  args: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
): { readonly visas: readonly VisaOut[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { visas: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.city === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const visas = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + visas.length >= all.length) return { visas };
  const last = visas.at(-1)?.city ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.city === last).length === 1 ? last : String(start + visas.length);
  return { visas, nextCursor };
}

const ser = ({ about: _a, hue: _h, busy: _b, error: _e, from, until, ...rest }: VisaPage): VisaOut => ({
  ...rest,
  ...(from !== undefined ? { from } : {}),
  ...(until !== undefined ? { until } : {}),
});

export function passportCommands(ops: PassportCommandOps) {
  const cityOf = (ref: string): string => {
    const q = ref.trim();
    if (!q || q.startsWith("did:")) return q;
    const low = q.replace(/^@/, "").toLowerCase();
    return ops.booklet().pages.find((p) => p.name.toLowerCase() === low || p.handle.toLowerCase() === low)?.city ?? q;
  };
  const step = "passport.show";
  const noId = () => refused("forbidden", "No identity", undefined, "Sign in.");
  const onCity = async <T>(
    city: string,
    errCode: ActionErrorCode,
    fn: (c: string) => Promise<CmdFail>,
    ok: (c: string) => T,
  ): Promise<ActionOutcome<T>> => {
    await ops.ready?.();
    const c = cityOf(city);
    const err = await fn(c);
    if (!err) return { ok: true, data: ok(c) };
    return typeof err === "string" ? refused(errCode, err, undefined, step) : refused(err.code, err.message, undefined, step);
  };
  return defineCommands<Args, Ret>(
    {
      show: {
        doc: "Show passport holder details, city visas, and any held invite for the active identity or a looked-up resident.",
        effect: "read",
        args: s.object({
          who: s.optional(s.doc(s.string(128), "Optional DID or @handle to look up; defaults to the active identity")),
          city: s.optional(s.doc(s.string(128), "Optional city DID, handle, or display name to filter visas")),
          limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
          cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
        }),
        ret: s.object({
          holder: s.object({ did: s.optional(s.string()), name: s.string() }),
          visas: s.array(visaOutSchema, MAX),
          held: s.optional(heldVisaInviteSchema),
          nextCursor: s.optional(s.string()),
        }),
        async run({ who, city, limit, cursor }) {
          await ops.ready?.();
          const book = ops.booklet();
          const cf = city ? cityOf(city) : undefined;
          const t = who?.trim();
          if (t && t !== book.holder.did) {
            const hit = ops.lookup(t, cf);
            if (!hit) return refused("not_found", "Not found.", "who", "Pass DID/@handle.");
            const page = paginateVisas(hit.visas, { limit, cursor });
            return {
              ok: true,
              data: {
                holder: { did: hit.did, name: hit.name },
                visas: page.visas,
                ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
              },
            };
          }
          const held = ops.held();
          const allVisas = (cf ? book.pages.filter((p) => p.city === cf) : book.pages).map(ser);
          const page = paginateVisas(allVisas, { limit, cursor });
          return {
            ok: true,
            data: {
              holder: { ...(book.holder.did ? { did: book.holder.did } : {}), name: book.holder.name },
              visas: page.visas,
              ...(held && (!cf || held.city === cf) ? { held } : {}),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      listVisas: {
        doc: "List passport visas for the active identity, optionally filtered by visa standing.",
        effect: "read",
        args: s.object({
          kind: s.optional(
            s.doc(
              s.oneOf("resident", "past", "held", "waiting", "visit"),
              "Optional visa kind filter (resident, past, held, waiting, or visit)",
            ),
          ),
          limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
          cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
        }),
        ret: s.object({
          visas: s.array(visaOutSchema, MAX),
          nextCursor: s.optional(s.string()),
        }),
        async run({ kind, limit, cursor }) {
          await ops.ready?.();
          const list = ops.booklet().pages;
          const allVisas = (kind ? list.filter((p) => p.kind === kind) : list).map(ser);
          const page = paginateVisas(allVisas, { limit, cursor });
          return {
            ok: true as const,
            data: {
              visas: page.visas,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      code: {
        doc: "Generate a signed passport proof code for the active identity, optionally scoped to a city.",
        effect: "read",
        args: s.object({
          city: s.optional(s.doc(s.string(128), "Optional city DID, handle, or display name to include in the proof")),
        }),
        ret: s.object({ code: s.string(MAX) }),
        nextStep: "Sign in.",
        async run({ city }) {
          if (!ops.signedIn()) return noId();
          if (city) await ops.ready?.();
          return { ok: true as const, data: { code: await ops.code(city ? cityOf(city) : undefined) } };
        },
      },
      joinWith: {
        doc: "Accept or hold a city invitation link or invite code on this device.",
        effect: "write",
        args: s.object({
          code: s.doc(T2K, "City invitation URL or invite code"),
        }),
        ret: s.object({
          city: s.string(),
          state: s.oneOf("held", "guest", "resident"),
          reserved: s.optional(s.string()),
        }),
        nextStep: "Check invite.",
        async run({ code }) {
          const r = await ops.joinWith(code);
          return "error" in r ? refused("invalid", r.error, "code", "Pass invite.") : { ok: true, data: r };
        },
      },
      claimInvite: {
        doc: "Claim a held city invitation to join as a resident and optionally adopt its reserved handle.",
        effect: "write",
        args: s.object({
          city: C128,
          keepHandle: s.optional(s.doc(B, "Set true to keep your existing handle instead of claiming the reserved handle")),
        }),
        ret: s.object({ city: s.string(), claimed: B }),
        run: ({ city, keepHandle }) =>
          onCity(
            city,
            "conflict",
            (c) => ops.claim(c, keepHandle),
            (c) => ({ city: c, claimed: true }),
          ),
      },
      acceptReserved: {
        doc: "Accept or release a reserved handle seat assigned to the active identity in a city.",
        effect: "write",
        args: s.object({
          city: C128,
          keepHandle: s.doc(B, "True to keep your current handle and release the seat, false to claim the reserved handle"),
        }),
        ret: s.object({ city: s.string(), keepHandle: B }),
        run: ({ city, keepHandle }) =>
          onCity(
            city,
            "conflict",
            (c) => ops.settle(c, keepHandle),
            (c) => ({ city: c, keepHandle }),
          ),
      },
      ask: {
        doc: "Request residency in a city with an optional invitation token and note to coordinators.",
        effect: "write",
        args: s.object({
          city: C128,
          invitation: s.optional(s.doc(s.string(2048), "Optional invitation URL or code")),
          note: s.optional(s.doc(s.string(200), "Optional short note to city coordinators")),
        }),
        ret: s.object({ city: s.string(), asked: B }),
        run: ({ city, invitation, note }) =>
          onCity(
            city,
            "invalid",
            (c) => ops.ask(c, invitation ?? "", note),
            (c) => ({ city: c, asked: true }),
          ),
      },
      take: {
        doc: "Inspect and handle a scanned QR payload, login link, city invite, or signed passport proof code.",
        effect: "write",
        args: s.object({
          text: s.doc(T2K, "Scanned QR text, login link, city invitation URL, or passport proof code"),
        }),
        ret: s.object({
          kind: s.oneOf("city", "met", "login"),
          city: s.optional(s.string()),
          code: s.optional(s.string(MAX)),
          met: s.optional(metSchema),
        }),
        nextStep: "Pass code.",
        async run({ text }) {
          const r = await ops.take(text);
          if (r.kind === "no") return refused("invalid", r.why, "text", "Pass code.");
          return {
            ok: true,
            data:
              r.kind === "city"
                ? { kind: "city", city: r.city }
                : r.kind === "login"
                  ? { kind: "login", code: r.code }
                  : { kind: "met", met: r.met },
          };
        },
      },
      leave: {
        doc: "Relinquish residency in a city for the active identity.",
        effect: "write",
        confirm: true,
        args: s.object({ city: C128 }),
        ret: s.object({ city: s.string(), left: B }),
        async run({ city }) {
          if (!ops.signedIn()) return noId();
          await ops.ready?.();
          const c = cityOf(city);
          await ops.leave(c);
          return { ok: true as const, data: { city: c, left: true } };
        },
      },
    },
    { nextStep: step },
  );
}

export type PassportCommands = ReturnType<typeof passportCommands>;
