import { identityOf } from "@pol/contract/identity";
import { appId } from "@pol/contract/market";
import { V02_APPS } from "@pol/contract/routes";
import type { Line, UpgradeService } from "@pol/upgrade/device";
import type { UpgradeModel } from "@pol/upgrade/model";
import { type DidResolver, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import type { Held } from "./keys.ts";

const POL = "pol";
const CARRIED = "pol.apps.carried";

function carryApps(ctx: Context, upgrade: UpgradeService, oldId: string, lines: Iterable<Line>): void {
  const apps = ctx.get("apps");
  if (!apps) return;
  const did = ctx.get("keys")?.did();
  const storageKey = did ? `${CARRIED}:${did}` : CARRIED;
  let done: string[] = [];
  try {
    done = JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem(CARRIED) ?? "[]") as string[];
  } catch {
    done = [];
  }
  if (done.includes(oldId)) return;
  const old = upgrade.oldApps(lines, oldId);
  const ids = (names: readonly string[]): string[] => names.filter((name) => V02_APPS.has(name)).map((name) => appId(POL, name));
  void apps.carry(ids(old.kept), ids(old.removed)).then(
    () => {
      try {
        localStorage.setItem(storageKey, JSON.stringify([...done, oldId]));
      } catch {}
    },
    (err: unknown) => ctx.logger("upgrade").debug(err),
  );
}

/**
 * Answers the kernel when it asks for the recovery key of the identity on this device (ctx.registration: the
 * directory lost the identity, and the two keys that made it register it again).
 */
export function lendRecoveryKey(
  ctx: Context,
  load: () => Promise<Held | undefined>,
  get?: (did: string) => Promise<Held | undefined>,
): void {
  ctx.on("registration/recovery-key", async (did) => {
    const held = get ? await get(did) : await load();
    return held?.did === did ? held.rotation : undefined;
  });
}

export interface Wiring {
  readonly city: string;
  readonly directory: string;
  /** The resolver keys are checked with, read when a check is made. */
  readonly resolver: () => DidResolver;
  /** Keeps the keys in this origin's key store (keys.ts). */
  readonly save: (held: Held) => Promise<void>;
  /** Refreshes the person model once the upgraded identity's keys are saved. */
  readonly readKeys?: () => Promise<void>;
}

/**
 * The upgrade's table of steps for this page's city (packages/upgrade model.ts), given the identity side from this
 * device; undefined on a device without the upgrade's row.
 */
export function upgradeSteps(ctx: Context, w: Wiring): UpgradeModel | undefined {
  const upgrade = ctx.get("upgrade");
  return upgrade?.model({
    city: w.city,
    submit: (did, op) => submitOperation(w.directory, did, op),
    isCurrentKey: (did, pub) => w.resolver().isCurrentKey(did, pub),
    async keep(held) {
      await w.save(held);
      ctx.get("keys")?.load(identityOf(held.did, held.secret));
      await w.readKeys?.();
    },
    apps: (oldId, lines) => carryApps(ctx, upgrade, oldId, lines),
  });
}
