// The device's side of continuing as a V0.2 identity. Finding the old
// identity, choosing its did:zu and the steps after it are the upgrade
// plugin's (packages/upgrade: old.ts, continuity.ts, model.ts). The shell
// gives it the identity side it asks for (the directory and this origin's key
// store, until identity is a plugin of its own) and the app roster's share.

import { appId } from "@pol/device";
import { domain } from "@pol/ui/words";
import { type OldIdentity, type Outcome, oldApps } from "@pol/upgrade/device";
import { outcomeOf, type UpgradeModel } from "@pol/upgrade/model";
import { type DidResolver, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import type { Held } from "../keys.ts";
import { V02_APPS } from "../shell/addresses.ts";

const tId = domain("pol-identity");

/** The publisher of the apps that come with pol (packages/app-workshop POL). */
const POL = "pol";
const CARRIED = "pol.apps.carried";

/**
 * Once for each old identity on this device: the apps the person installed themselves in V0.2 are handed to the
 * app roster, which installs those pol ships when it next reads the workshop, and does not bring back as a default
 * one they took off. Once only: what they install or remove in V0.3 afterwards is theirs to decide.
 */
function carryApps(ctx: Context, oldId: string, lines: Parameters<typeof oldApps>[0]): void {
  const apps = ctx.get("apps");
  if (!apps) return;
  let done: string[] = [];
  try {
    done = JSON.parse(localStorage.getItem(CARRIED) ?? "[]") as string[];
  } catch {
    done = [];
  }
  if (done.includes(oldId)) return;
  const old = oldApps(lines, oldId);
  const ids = (names: readonly string[]): string[] => names.filter((name) => V02_APPS.has(name)).map((name) => appId(POL, name));
  void apps.carry(ids(old.kept), ids(old.removed)).then(
    () => {
      try {
        localStorage.setItem(CARRIED, JSON.stringify([...done, oldId]));
      } catch {
        // no storage: asked again next time, which changes nothing that was not changed since
      }
    },
    (err: unknown) => ctx.logger("upgrade").debug(err),
  );
}

export interface Wiring {
  readonly city: string;
  readonly directory: string;
  readonly resolver: DidResolver;
  /** Keeps the keys in this origin's key store (keys.ts). */
  readonly save: (held: Held) => Promise<void>;
}

/**
 * The upgrade's table of steps for this page's city (packages/upgrade model.ts), given the identity side from this
 * device; undefined on a device without the upgrade's row.
 */
export function upgradeSteps(ctx: Context, w: Wiring): UpgradeModel | undefined {
  return ctx.get("upgrade")?.model({
    city: w.city,
    submit: (did, op) => submitOperation(w.directory, did, op),
    isCurrentKey: (did, pub) => w.resolver.isCurrentKey(did, pub),
    async keep(held) {
      await w.save(held);
      ctx.get("keys")?.load({ did: held.did, signer: secretKeySigner(held.secret) });
    },
    apps: (oldId, lines) => carryApps(ctx, oldId, lines),
  });
}

/** Continues as `old` through the steps, and says what came of it in the words of the welcome (continue-page.ts). */
export async function continueWith(steps: UpgradeModel | undefined, old: OldIdentity): Promise<Outcome> {
  if (!steps) throw new Error(tId("这台设备没有升级用的插件"));
  await steps.begin(old);
  const outcome = outcomeOf(steps.getSnapshot());
  if (!outcome) throw new Error("the upgrade's steps came to no outcome");
  return outcome;
}
