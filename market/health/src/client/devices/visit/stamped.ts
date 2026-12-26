import type { Deps } from "../../deps.ts";
import { KINDS, type Kind } from "../registry.tsx";
import type { Stamped } from "./visits.ts";

const keyOf = (kind: Kind): string => `stamp.${kind}`;

export async function readStamped(deps: Pick<Deps, "db">): Promise<Stamped | null> {
  try {
    const got = await deps.db.rpc.getSettings({ keys: KINDS.map(keyOf) });
    const out: Stamped = {};
    for (const kind of KINDS) {
      const at = got[keyOf(kind)];
      if (typeof at === "number") out[kind] = at;
    }
    return out;
  } catch {
    return null;
  }
}

export function keepStamped(deps: Pick<Deps, "db">, given: Stamped): void {
  const values = Object.fromEntries(KINDS.flatMap((kind) => (given[kind] === undefined ? [] : [[keyOf(kind), given[kind]]])));
  void deps.db.rpc.setSettings({ values }).catch(() => undefined);
}

export function latestOf(a: Stamped, b: Stamped): Stamped {
  const out: Stamped = {};
  for (const kind of KINDS) {
    const at = Math.max(a[kind] ?? 0, b[kind] ?? 0);
    if (at) out[kind] = at;
  }
  return out;
}
