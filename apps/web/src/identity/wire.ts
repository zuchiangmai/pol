// The device's side of continuing as a V0.2 identity: what continuity.ts asks
// for, from the device's kernel (link, sync, store, keys) and the upgrade row
// of the device bundle (`ctx.upgrade`, packages/upgrade).

import { appId } from "@pol/device";
import { domain } from "@pol/ui/words";
import { FROM_TYPE } from "@pol/upgrade";
import { type OldIdentity, oldApps, readOld } from "@pol/upgrade/device";
import { type DidResolver, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import type { Held } from "../keys.ts";
import { V02_APPS } from "../shell/addresses.ts";
import { type CarryResult, type ContinueEnv, claimsOf, type Found } from "./continuity.ts";

/** At most this many pages of the host's v02/from records are read before the answer counts as not had. */
const MAX_PAGES = 50;

const tId = domain("pol-identity");

/** Asks the city's host, then this device's store, where an old identity went. */
async function find(ctx: Context, city: string, oldId: string, pub: string): Promise<Found> {
  const link = ctx.get("link");
  const claims: string[] = [];
  let reached = false;
  if (link) {
    try {
      let from: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const params = new URLSearchParams({ to: city, type: FROM_TYPE });
        if (from !== undefined) params.set("from", from);
        const res = await link.request(`/.well-known/zu-recs?${params}`, {}, { always: true });
        const read = claimsOf(new Uint8Array(await res.arrayBuffer()), oldId, pub);
        claims.push(...read.claims.filter((did) => !claims.includes(did)));
        if (read.next === undefined) {
          reached = true;
          break;
        }
        from = read.next;
      }
    } catch {
      reached = false;
    }
  }
  // The store checks each record against its signer's keys; it is brought in line with the host first.
  if (reached) await ctx.get("sync")?.now({ to: city, type: FROM_TYPE });
  const verified = (await ctx.get("store")?.query({ to: city, type: FROM_TYPE })) ?? [];
  return { verified, reached, claims };
}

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

/** Signs again, as the person, what they wrote in V0.2 as `oldId`: the V0.2 records this browser keeps, and the host's. */
export async function catchUp(ctx: Context, city: string, oldId: string): Promise<CarryResult> {
  const upgrade = ctx.get("upgrade");
  if (!upgrade) throw new Error(tId("这台设备没有升级用的插件"));
  const kept = await readOld(oldId);
  carryApps(ctx, oldId, kept);
  const lines = [...kept, ...(await upgrade.fromHost(oldId))];
  const { written, same, plan, refused } = await upgrade.carryOver(oldId, city, lines);
  return { written, same, waiting: plan.waiting.length, ...(refused === undefined ? {} : { refused }) };
}

/**
 * Each time the page opens with an identity that came from V0.2: what waited
 * for others to upgrade is signed now (packages/upgrade README.md "没做的").
 * Quiet: what it cannot do now it does on a later opening.
 */
export async function catchUpAll(ctx: Context, city: string, did: string): Promise<void> {
  const links = (await ctx.get("store")?.query({ by: did, type: FROM_TYPE })) ?? [];
  for (const id of new Set(links.map((r) => r.header.key))) {
    await catchUp(ctx, city, id).catch((err: unknown) => ctx.logger("upgrade").debug(err));
  }
}

export interface Wiring {
  readonly city: string;
  readonly directory: string;
  readonly resolver: DidResolver;
  /** Keeps the keys in this origin's key store (keys.ts). */
  readonly save: (held: Held) => Promise<void>;
}

/** What continuity.ts needs, from this device. */
export function deviceEnv(ctx: Context, w: Wiring): ContinueEnv {
  return {
    find: (oldId, pub) => find(ctx, w.city, oldId, pub),
    submit: (did, op) => submitOperation(w.directory, did, op),
    isCurrentKey: (did, pub) => w.resolver.isCurrentKey(did, pub),
    async keep(held) {
      await w.save(held);
      ctx.get("keys")?.load({ did: held.did, signer: secretKeySigner(held.secret) });
    },
    async carry(old: OldIdentity) {
      const upgrade = ctx.get("upgrade");
      if (!upgrade) throw new Error(tId("这台设备没有升级用的插件"));

      await upgrade.link(old, w.city);
      return catchUp(ctx, w.city, old.id);
    },
  };
}
