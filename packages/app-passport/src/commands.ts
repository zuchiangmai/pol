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
  readonly show: { readonly who?: string; readonly city?: string };
  readonly listVisas: { readonly kind?: VisaPage["kind"] };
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
  };
  readonly listVisas: { readonly visas: readonly VisaOut[] };
  readonly code: { readonly code: string };
  readonly joinWith: PassportTaken;
  readonly claimInvite: { readonly city: string; readonly claimed: boolean };
  readonly acceptReserved: { readonly city: string; readonly keepHandle: boolean };
  readonly ask: { readonly city: string; readonly asked: boolean };
  readonly take: { readonly kind: "city" | "met" | "login"; readonly city?: string; readonly code?: string; readonly met?: Met };
  readonly leave: { readonly city: string; readonly left: boolean };
}

const B = s.boolean();
const C128 = s.doc(s.text(128), "City DID, handle, or display name");
const T2K = s.text(2048);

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
        }),
        async run({ who, city }) {
          await ops.ready?.();
          const book = ops.booklet();
          const cf = city ? cityOf(city) : undefined;
          const t = who?.trim();
          if (t && t !== book.holder.did) {
            const hit = ops.lookup(t, cf);
            return hit
              ? { ok: true, data: { holder: { did: hit.did, name: hit.name }, visas: hit.visas } }
              : refused("not_found", "Not found.", "who", "Pass DID/@handle.");
          }
          const held = ops.held();
          return {
            ok: true,
            data: {
              holder: { ...(book.holder.did ? { did: book.holder.did } : {}), name: book.holder.name },
              visas: (cf ? book.pages.filter((p) => p.city === cf) : book.pages).map(ser),
              ...(held && (!cf || held.city === cf) ? { held } : {}),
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
        }),
        async run({ kind }) {
          await ops.ready?.();
          const list = ops.booklet().pages;
          return { ok: true as const, data: { visas: (kind ? list.filter((p) => p.kind === kind) : list).map(ser) } };
        },
      },
      code: {
        doc: "Generate a signed passport proof code for the active identity, optionally scoped to a city.",
        effect: "read",
        args: s.object({
          city: s.optional(s.doc(s.string(128), "Optional city DID, handle, or display name to include in the proof")),
        }),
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
