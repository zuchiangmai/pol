// Pure order-invariant fold of `city/role` records per target city, waking
// device upgrade steps once per batch.

import type { Unit } from "@pol/contract/projection";
import { ROLE_TYPE } from "@pol/zu";

export function upgradeRolesUnit(): Unit<ReadonlyMap<string, string>, ReadonlyMap<string, string>> {
  return {
    key: "upgrade.roles",
    reads: [{ type: ROLE_TYPE, all: true }],
    version: 1,
    localOnly: true,
    init: () => new Map(),
    apply(state, record) {
      if (record.header.type !== ROLE_TYPE || record.header.to === undefined) return state;
      const to = record.header.to;
      const entry = `${record.cid.toString()}\u0000${record.pending === true ? "p" : "s"}`;
      const prev = state.get(to);
      if (prev !== undefined && prev.split("\n").includes(entry)) return state;
      const next = new Map(state);
      next.set(to, prev === undefined ? entry : `${prev}\n${entry}`);
      return next;
    },
    view(state) {
      const out = new Map<string, string>();
      for (const [to, raw] of state) out.set(to, raw.split("\n").sort().join("\n"));
      return out;
    },
  };
}
