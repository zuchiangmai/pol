import type { Deps } from "../deps.ts";
import type { Kind } from "../devices/device-names.ts";
import type { Stamped } from "./check-ins.tsx";

const KEYS: Record<Kind, string> = { seca: "stamp.seca", dynamo: "stamp.dynamo", fd: "stamp.fd", bike: "stamp.bike" };
const KINDS: readonly Kind[] = ["seca", "dynamo", "fd", "bike"];

export async function readStamped(deps: Pick<Deps, "db">): Promise<Stamped | null> {
  try {
    const got = await deps.db.rpc.getSettings({ keys: Object.values(KEYS) });
    const out: Stamped = {};
    for (const kind of KINDS) {
      const at = got[KEYS[kind]];
      if (typeof at === "number") out[kind] = at;
    }
    return out;
  } catch {
    return null;
  }
}

export function keepStamped(deps: Pick<Deps, "db">, given: Stamped): void {
  const values = Object.fromEntries(KINDS.flatMap((kind) => (given[kind] === undefined ? [] : [[KEYS[kind], given[kind]]])));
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
