import { type ActionOutcome, actionErrorOf, defineCommands, s } from "@pol/app-kit";
import type { Found, GuideApi, GuideSnapshot } from "./guide.ts";
import type { NameCheck, OutcomeKind, StepState } from "./model.ts";

interface UpgradeCommandOps {
  snapshot(): GuideSnapshot;
  readonly readKey: GuideApi["readKey"];
  readonly begin: GuideApi["begin"];
  readonly checkName: GuideApi["checkName"];
  readonly setName: GuideApi["setName"];
}

interface UpgradeStepSummary {
  readonly id: string;
  readonly state: StepState;
  readonly at: number;
}

interface UpgradeFoundSummary {
  readonly id: string;
  readonly name?: string;
  readonly typed?: boolean;
  readonly member?: boolean;
  readonly records?: number;
  readonly waiting?: number;
  readonly office?: number;
  readonly linkState?: "linked" | "refused" | "none";
}

interface UpgradeCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly inspect: { readonly id?: string };
  readonly readKey: { readonly text: string };
  readonly migrate: { readonly id: string };
  readonly checkName: { readonly name: string };
  readonly setName: { readonly name: string };
}

interface UpgradeCommandRet {
  readonly status: {
    readonly old?: { readonly id: string; readonly name?: string };
    readonly outcome?: OutcomeKind;
    readonly busy: boolean;
    readonly foundCount: number;
    readonly steps: readonly UpgradeStepSummary[];
  };
  readonly inspect: { readonly found: readonly UpgradeFoundSummary[]; readonly steps: readonly UpgradeStepSummary[] };
  readonly readKey: { readonly id: string };
  readonly migrate: { readonly started: boolean; readonly id: string; readonly outcome?: OutcomeKind; readonly busy: boolean };
  readonly checkName: { readonly name: string; readonly status: NameCheck };
  readonly setName: { readonly name: string; readonly claimed: boolean };
}

const stepsOf = (snap: GuideSnapshot): UpgradeStepSummary[] => snap.steps.map((st) => ({ id: st.id, state: st.state, at: st.at }));

const foundOf = (f: Found): UpgradeFoundSummary => ({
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

const wrap = async <T>(fn: () => Promise<T>, nextStep: string): Promise<ActionOutcome<T>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    return { ok: false, error: { ...base, nextStep: base.nextStep ?? nextStep } };
  }
};

const { object: obj, optional: opt, string: str, text: txt } = s;

export function upgradeCommands(ops: UpgradeCommandOps) {
  return defineCommands<UpgradeCommandArgs, UpgradeCommandRet>({
    status: {
      doc: "V0.2 upgrade status.",
      effect: "read",
      run: () =>
        wrap(async () => {
          const snap = ops.snapshot();
          return {
            ...(snap.old ? { old: snap.old } : {}),
            ...(snap.outcome !== undefined ? { outcome: snap.outcome } : {}),
            busy: snap.busy,
            foundCount: snap.found?.length ?? 0,
            steps: stepsOf(snap),
          };
        }, "Retry."),
    },
    inspect: {
      doc: "Inspect V0.2 identities.",
      effect: "read",
      args: obj({ id: opt(str(128)) }),
      run: ({ id }) =>
        wrap(async () => {
          const snap = ops.snapshot();
          const all = snap.found ?? [];
          const q = id?.trim();
          return { found: (q ? all.filter((f) => f.id === q) : all).map(foundOf), steps: stepsOf(snap) };
        }, "Retry."),
    },
    readKey: {
      doc: "Parse V0.2 recovery key.",
      effect: "write",
      args: obj({ text: str(512) }),
      async run({ text }): Promise<ActionOutcome<UpgradeCommandRet["readKey"]>> {
        try {
          const got = await ops.readKey(text);
          if ("id" in got) return { ok: true, data: { id: got.id } };
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: got.refused === "empty" ? "Enter your recovery key." : "One character in the recovery key is wrong. Check it.",
              nextStep: "Pass valid sibian-key-1:... key.",
            },
          };
        } catch (err) {
          const base = actionErrorOf(err);
          return { ok: false, error: { ...base, nextStep: base.nextStep ?? "Verify key." } };
        }
      },
    },
    migrate: {
      doc: "Migrate V0.2 identity to V0.3.",
      effect: "write",
      confirm: true,
      args: obj({ id: txt(128) }),
      async run({ id }): Promise<ActionOutcome<UpgradeCommandRet["migrate"]>> {
        try {
          const clean = id.trim();
          await ops.begin(clean);
          const snap = ops.snapshot();
          return {
            ok: true,
            data: { started: true, id: clean, ...(snap.outcome !== undefined ? { outcome: snap.outcome } : {}), busy: snap.busy },
          };
        } catch (err) {
          const missing = err instanceof Error && err.message.includes("not on this device");
          const base = actionErrorOf(err);
          return {
            ok: false,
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
      args: obj({ name: txt(64) }),
      run: ({ name }) => wrap(async () => ({ name: name.trim().toLowerCase(), status: await ops.checkName(name) }), "Retry."),
    },
    setName: {
      doc: "Claim short handle.",
      effect: "write",
      args: obj({ name: txt(64) }),
      run: ({ name }) =>
        wrap(async () => {
          await ops.setName(name);
          return { name: name.trim().toLowerCase(), claimed: true };
        }, "Run upgrade.checkName."),
    },
  });
}

export type UpgradeCommands = ReturnType<typeof upgradeCommands>;
