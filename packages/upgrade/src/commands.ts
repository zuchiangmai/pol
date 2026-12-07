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
  readonly status: Readonly<Record<string, never>>;
  readonly inspect: { readonly id?: string };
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
  };
  readonly inspect: { readonly found: readonly ReturnType<typeof foundOf>[]; readonly steps: ReturnType<typeof stepsOf> };
  readonly readKey: { readonly id: string };
  readonly migrate: { readonly started: boolean; readonly id: string; readonly outcome?: OutcomeKind; readonly busy: boolean };
  readonly checkName: { readonly name: string; readonly status: NameCheck };
  readonly setName: { readonly name: string; readonly claimed: boolean };
}

const { object: obj, optional: opt, string: str, text: txt } = s;

export function upgradeCommands(ops: UpgradeCommandOps) {
  return defineCommands<Args, Ret>(
    {
      status: {
        doc: "V0.2 upgrade status.",
        effect: "read",
        async run() {
          const snap = ops.snapshot();
          return {
            ok: true as const,
            data: {
              ...(snap.old ? { old: snap.old } : {}),
              ...(snap.outcome !== undefined ? { outcome: snap.outcome } : {}),
              busy: snap.busy,
              foundCount: snap.found?.length ?? 0,
              steps: stepsOf(snap),
            },
          };
        },
      },
      inspect: {
        doc: "Inspect V0.2 identities.",
        effect: "read",
        args: obj({ id: opt(str(128)) }),
        async run({ id }) {
          const snap = ops.snapshot();
          const all = snap.found ?? [];
          const q = id?.trim();
          return { ok: true as const, data: { found: (q ? all.filter((f) => f.id === q) : all).map(foundOf), steps: stepsOf(snap) } };
        },
      },
      readKey: {
        doc: "Parse V0.2 recovery key.",
        effect: "write",
        args: obj({ text: str(512) }),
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
        args: obj({ id: txt(128) }),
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
        args: obj({ name: txt(64) }),
        async run({ name }) {
          return { ok: true as const, data: { name: name.trim().toLowerCase(), status: await ops.checkName(name) } };
        },
      },
      setName: {
        doc: "Claim short handle.",
        effect: "write",
        args: obj({ name: txt(64) }),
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
