// Pure order-invariant fold of `garden/*` record signatures per signer, used
// by `GardenClient` to invalidate cached host space responses on local changes.

import type { Unit } from "@pol/contract/projection";

export function gardenSpacesUnit(): Unit<ReadonlyMap<string, string>, ReadonlyMap<string, string>> {
  return {
    key: "garden.spaces",
    reads: [{ type: "garden/*" }],
    version: 1,
    localOnly: true,
    init: () => new Map(),
    apply(state, record) {
      if (!record.header.type.startsWith("garden/")) return state;
      const by = record.header.by;
      const entry = `${record.cid.toString()}\u0000${record.pending === true ? "p" : "s"}`;
      const prev = state.get(by);
      if (prev !== undefined && prev.split("\n").includes(entry)) return state;
      const next = new Map(state);
      next.set(by, prev === undefined ? entry : `${prev}\n${entry}`);
      return next;
    },
    view(state) {
      const out = new Map<string, string>();
      for (const [by, raw] of state) out.set(by, raw.split("\n").sort().join("\n"));
      return out;
    },
  };
}
