import { type ActionError, type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, type Schema, s } from "@pol/app-kit";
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

export interface PassportCommandOps {
  booklet(): Booklet;
  held(): HeldVisaInvite | null;
  lookup(who: string, city?: string): PassportLookup | undefined;
  code(city?: string): Promise<string>;
  joinWith(code: string): Promise<PassportTaken | { readonly error: string }>;
  claim(city: string, keepHandle?: boolean): Promise<string | undefined>;
  settle(city: string, keepHandle: boolean): Promise<string | undefined>;
  ask(city: string, invitation: string, note?: string): Promise<string | undefined>;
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
const S128 = s.optional(s.string(128));
const C128 = s.text(128);
const T2K = s.text(2048);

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

const ser = ({ about: _a, hue: _h, busy: _b, error: _e, from, until, ...rest }: VisaPage): VisaOut => ({
  ...rest,
  ...(from !== undefined ? { from } : {}),
  ...(until !== undefined ? { until } : {}),
});

const bad = (code: ActionErrorCode, messageKey: string, nextStep: string, field?: string): Readonly<{ ok: false; error: ActionError }> => ({
  ok: false,
  error: { code, retryable: false, messageKey, nextStep, ...(field ? { field } : {}) },
});

const tryRun = async <T>(fn: () => Promise<ActionOutcome<T>>, nextStep: string, field?: string): Promise<ActionOutcome<T>> => {
  try {
    return await fn();
  } catch (err) {
    const base = actionErrorOf(err);
    const msg = err instanceof Error && err.message && base.messageKey === "Something went wrong here." ? err.message : base.messageKey;
    return { ok: false, error: { ...base, ...(field ? { field } : {}), messageKey: msg, nextStep: base.nextStep ?? nextStep } };
  }
};

export function passportCommands(ops: PassportCommandOps) {
  const cityOf = (ref: string): string => {
    const q = ref.trim();
    if (!q || q.startsWith("did:")) return q;
    const low = q.replace(/^@/, "").toLowerCase();
    return ops.booklet().pages.find((p) => p.name.toLowerCase() === low || p.handle.toLowerCase() === low)?.city ?? q;
  };
  const step = "Run passport.show.";
  const noId = () => bad("forbidden", "No identity", "Unlock an identity.");
  const onCity = <T>(
    city: string,
    errCode: ActionErrorCode,
    fn: (c: string) => Promise<string | undefined>,
    ok: (c: string) => T,
  ): Promise<ActionOutcome<T>> =>
    tryRun(async () => {
      const c = cityOf(city);
      const err = await fn(c);
      return err ? bad(errCode, err, step) : { ok: true, data: ok(c) };
    }, step);
  return defineCommands<Args, Ret>({
    show: r<Args["show"], Ret["show"]>("Show passport.", s.object({ who: S128, city: S128 }), async ({ who, city }) => {
      const book = ops.booklet();
      const cf = city ? cityOf(city) : undefined;
      const t = who?.trim();
      if (t && t !== book.holder.did) {
        const hit = ops.lookup(t, cf);
        return hit
          ? { ok: true, data: { holder: { did: hit.did, name: hit.name }, visas: hit.visas } }
          : bad("not_found", "Person not found.", "Pass DID or @handle.", "who");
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
    }),
    listVisas: r(
      "List visas.",
      s.object({ kind: s.optional(s.oneOf("resident", "past", "held", "waiting", "visit")) }),
      async ({ kind }) => {
        const list = ops.booklet().pages;
        return { ok: true, data: { visas: (kind ? list.filter((p) => p.kind === kind) : list).map(ser) } };
      },
    ),
    code: r("Sign proof code.", s.object({ city: S128 }), ({ city }) =>
      ops.signedIn()
        ? tryRun(async () => ({ ok: true, data: { code: await ops.code(city ? cityOf(city) : undefined) } }), "Unlock an identity.")
        : Promise.resolve(noId()),
    ),
    joinWith: w("Hold invite.", s.object({ code: T2K }), ({ code }) =>
      tryRun(
        async () => {
          const r = await ops.joinWith(code);
          return "error" in r ? bad("invalid", r.error, "Pass valid invite.", "code") : { ok: true, data: r };
        },
        "Check invite.",
        "code",
      ),
    ),
    claimInvite: w("Claim invite.", s.object({ city: C128, keepHandle: s.optional(B) }), ({ city, keepHandle }) =>
      onCity(
        city,
        "conflict",
        (c) => ops.claim(c, keepHandle),
        (c) => ({ city: c, claimed: true }),
      ),
    ),
    acceptReserved: w("Settle handle.", s.object({ city: C128, keepHandle: B }), ({ city, keepHandle }) =>
      onCity(
        city,
        "conflict",
        (c) => ops.settle(c, keepHandle),
        (c) => ({ city: c, keepHandle }),
      ),
    ),
    ask: w(
      "Ask residency.",
      s.object({ city: C128, invitation: s.optional(s.string(2048)), note: s.optional(s.string(200)) }),
      ({ city, invitation, note }) =>
        onCity(
          city,
          "invalid",
          (c) => ops.ask(c, invitation ?? "", note),
          (c) => ({ city: c, asked: true }),
        ),
    ),
    take: w("Handle code.", s.object({ text: T2K }), ({ text }) =>
      tryRun(
        async () => {
          const r = await ops.take(text);
          if (r.kind === "no") return bad("invalid", r.why, "Pass valid code.", "text");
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
        "Pass valid code.",
        "text",
      ),
    ),
    leave: w(
      "Leave city.",
      s.object({ city: C128 }),
      ({ city }) =>
        ops.signedIn()
          ? tryRun(async () => {
              const c = cityOf(city);
              await ops.leave(c);
              return { ok: true, data: { city: c, left: true } };
            }, step)
          : Promise.resolve(noId()),
      true,
    ),
  });
}

export type PassportCommands = ReturnType<typeof passportCommands>;
