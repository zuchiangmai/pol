import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, refused, type Schema, s } from "@pol/app-kit";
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
const S128 = s.optional(s.string(128));
const C128 = s.text(128);
const T2K = s.text(2048);

const cmd = <E extends "read" | "write", A extends Record<string, unknown>, R>(
  effect: E,
  doc: string,
  args: Schema<A>,
  run: (a: A) => Promise<ActionOutcome<R>>,
  confirm?: true,
) => ({ doc, effect, args, run, ...(confirm ? { confirm } : {}) });

const ser = ({ about: _a, hue: _h, busy: _b, error: _e, from, until, ...rest }: VisaPage): VisaOut => ({
  ...rest,
  ...(from !== undefined ? { from } : {}),
  ...(until !== undefined ? { until } : {}),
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
  const step = "passport.show";
  const noId = () => refused("forbidden", "No identity", undefined, "Sign in.");
  const onCity = <T>(
    city: string,
    errCode: ActionErrorCode,
    fn: (c: string) => Promise<CmdFail>,
    ok: (c: string) => T,
  ): Promise<ActionOutcome<T>> =>
    tryRun(async () => {
      await ops.ready?.();
      const c = cityOf(city);
      const err = await fn(c);
      if (!err) return { ok: true, data: ok(c) };
      return typeof err === "string" ? refused(errCode, err, undefined, step) : refused(err.code, err.message, undefined, step);
    }, step);
  return defineCommands<Args, Ret>({
    show: cmd<"read", Args["show"], Ret["show"]>("read", "Show.", s.object({ who: S128, city: S128 }), async ({ who, city }) => {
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
    }),
    listVisas: cmd(
      "read",
      "Visas.",
      s.object({ kind: s.optional(s.oneOf("resident", "past", "held", "waiting", "visit")) }),
      async ({ kind }) => {
        await ops.ready?.();
        const list = ops.booklet().pages;
        return { ok: true, data: { visas: (kind ? list.filter((p) => p.kind === kind) : list).map(ser) } };
      },
    ),
    code: cmd("read", "Code.", s.object({ city: S128 }), ({ city }) =>
      ops.signedIn()
        ? tryRun(async () => {
            if (city) await ops.ready?.();
            return { ok: true, data: { code: await ops.code(city ? cityOf(city) : undefined) } };
          }, "Sign in.")
        : Promise.resolve(noId()),
    ),
    joinWith: cmd("write", "Hold.", s.object({ code: T2K }), ({ code }) =>
      tryRun(
        async () => {
          const r = await ops.joinWith(code);
          return "error" in r ? refused("invalid", r.error, "code", "Pass invite.") : { ok: true, data: r };
        },
        "Check invite.",
        "code",
      ),
    ),
    claimInvite: cmd("write", "Claim.", s.object({ city: C128, keepHandle: s.optional(B) }), ({ city, keepHandle }) =>
      onCity(
        city,
        "conflict",
        (c) => ops.claim(c, keepHandle),
        (c) => ({ city: c, claimed: true }),
      ),
    ),
    acceptReserved: cmd("write", "Settle.", s.object({ city: C128, keepHandle: B }), ({ city, keepHandle }) =>
      onCity(
        city,
        "conflict",
        (c) => ops.settle(c, keepHandle),
        (c) => ({ city: c, keepHandle }),
      ),
    ),
    ask: cmd(
      "write",
      "Ask.",
      s.object({ city: C128, invitation: s.optional(s.string(2048)), note: s.optional(s.string(200)) }),
      ({ city, invitation, note }) =>
        onCity(
          city,
          "invalid",
          (c) => ops.ask(c, invitation ?? "", note),
          (c) => ({ city: c, asked: true }),
        ),
    ),
    take: cmd("write", "Take.", s.object({ text: T2K }), ({ text }) =>
      tryRun(
        async () => {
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
        "Pass code.",
        "text",
      ),
    ),
    leave: cmd(
      "write",
      "Leave.",
      s.object({ city: C128 }),
      ({ city }) =>
        ops.signedIn()
          ? tryRun(async () => {
              await ops.ready?.();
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
