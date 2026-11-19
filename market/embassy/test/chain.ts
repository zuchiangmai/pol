// The host's chain, as the tests need it: the test device keeps no `prev`, so this keeps it.

import type { TestDevice } from "@pol/app-kit/testing";
import { ROLE_TYPE, type ValueMap } from "@pol/zu";

export const CITY = "did:zu:city";

/**
 * The test device keeps no `prev`, so this stands in for the host's chain: it
 * remembers the `prev` each record was written with and hands it back on a
 * query. What the app writes keeps the `prev` the app gave, so the fold only
 * counts it when the app listed the chain's last record and what it acts on.
 */
export function chained(device: TestDevice) {
  const prevs = new Map<string, string[]>();
  const store = device.ctx.store as unknown as {
    query(q: object): Promise<{ cid: object; header: { by: string; type: string; key: string }; body: unknown; pending?: true }[]>;
    write(input: { type: string; key: string; prev?: readonly object[] }): Promise<void>;
  };
  const { query, write } = store;
  const cid = (text: string) => ({ toString: () => text, compare: (other: object) => text.localeCompare(String(other)) });
  store.write = async (input) => {
    prevs.set(`${device.ctx.city.now().me}|${input.type}|${input.key}`, (input.prev ?? []).map(String));
    await write(input);
  };
  store.query = async (q) =>
    (await query(q)).map((r) => ({
      cid: cid(String(r.cid)),
      header: { ...r.header, prev: (prevs.get(`${r.header.by}|${r.header.type}|${r.header.key}`) ?? []).map(cid) },
      body: r.body,
      ...(r.pending ? { pending: true as const } : {}),
    }));
  let n = 0;
  const last = (type: string): string => String(device.records(type).at(-1)?.cid);
  return {
    /** Puts a city/role record on the chain as `by` signed it, after the last one; returns its CID. */
    role(by: string, body: ValueMap, acts: string[] = []): string {
      const key = `s${n++}`;
      const before = device.records(ROLE_TYPE).length > 0 ? [last(ROLE_TYPE)] : [];
      prevs.set(`${by}|${ROLE_TYPE}|${key}`, [...before, ...acts]);
      device.seed(by, { type: ROLE_TYPE, key, to: CITY, body });
      return last(ROLE_TYPE);
    },
    /** The city admits `who` after their join, and gives them `kinds`. */
    resident(who: string, ...kinds: string[]): void {
      const join = this.role(who, { who, kind: "resident", ok: true });
      this.role(CITY, { who, kind: "resident", ok: true }, [join]);
      for (const kind of kinds) this.role(CITY, { who, kind, ok: true });
    },
  };
}
