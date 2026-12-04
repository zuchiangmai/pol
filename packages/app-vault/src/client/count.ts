import { draftMap, retractRecordsAtPath, type Unit } from "@pol/app-kit/projection";
import type { Header } from "@pol/zu";

type Held = ReadonlyMap<string, { readonly header: Pick<Header, "by" | "type" | "key"> }>;

/** Counts the records this device holds, each once by its CID: what the vault lists as its records. */
export function recordCountUnit(): Unit<Held, number> {
  return {
    key: "app-vault.count",
    reads: [{ all: true }],
    localOnly: true,
    version: 1,
    settleMs: 500,
    init: () => new Map(),
    apply(state, record, draft) {
      const id = record.cid.toString();
      if (state.has(id)) return state;
      const next = draftMap(state, draft);
      next.set(id, { header: { by: record.header.by, type: record.header.type, key: record.header.key } });
      return next;
    },
    retract: (state, path, draft) => retractRecordsAtPath(state, path, draft),
    view: (state) => state.size,
  };
}
