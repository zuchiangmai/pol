// Helper for seeding a city governance chain on the test device: each record
// links `prev` to the previous chain head and any records it acts on.

import type { TestDevice } from "@pol/app-kit/testing";
import { Cid, ROLE_TYPE, type ValueMap } from "@pol/zu";

export const CITY = "did:zu:city";

export function chained(device: TestDevice) {
  let n = 0;
  const lastCid = (type: string): Cid => {
    const rec = device.records(type).at(-1);
    if (!rec) throw new Error(`no ${type} record on test device`);
    return rec.cid;
  };
  return {
    /** Puts a city/role record on the chain as `by` signed it, after the last one; returns its CID. */
    role(by: string, body: ValueMap, acts: string[] = []): string {
      const key = `s${n++}`;
      const before = device.records(ROLE_TYPE).length > 0 ? [lastCid(ROLE_TYPE)] : [];
      device.seed(by, { type: ROLE_TYPE, key, to: CITY, body, prev: [...before, ...acts.map((s) => Cid.parse(s))] });
      return String(lastCid(ROLE_TYPE));
    },
    /** The city admits `who` after their join, and gives them `kinds`. */
    resident(who: string, ...kinds: string[]): void {
      const join = this.role(who, { who, kind: "resident", ok: true });
      this.role(CITY, { who, kind: "resident", ok: true }, [join]);
      for (const kind of kinds) this.role(CITY, { who, kind, ok: true });
    },
  };
}
