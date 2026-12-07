import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  type AuditEntry,
  createGenesis,
  DidResolver,
  operationCid,
  type PlcOperation,
  RESOLVER_DEFAULTS,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  updateOperation,
} from "../src/index.ts";

const DIR = "https://dir.test";
const REFRESH = RESOLVER_DEFAULTS.refreshMs;

async function person() {
  const rotation = rotationKey("p256", randomRotationSecret("p256"));
  const first = secretKeySigner(randomSecretKey()).pub;
  const { did, op } = await createGenesis({ rotation, zuKeys: [first] });
  const log: AuditEntry[] = [];
  let clock = Date.parse("2026-11-01T00:00:00Z");
  const append = (operation: PlcOperation): void => {
    clock += 1_000;
    log.push({ did, operation, cid: operationCid(operation), nullified: false, createdAt: new Date(clock).toISOString() });
  };
  append(op);
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${DIR}/${did}/log/audit`) return Response.json(log);
    if (url === `${DIR}/${did}/log/last`) return Response.json(log[log.length - 1]?.operation);
    return Response.json({ message: "not found" }, { status: 404 });
  }) as typeof globalThis.fetch;
  return {
    did,
    first,
    fetch,
    async add(): Promise<string> {
      const pub = secretKeySigner(randomSecretKey()).pub;
      append(await updateOperation(log[log.length - 1]?.operation as PlcOperation, { zuKeys: [first, pub] }, rotation));
      return pub;
    },
  };
}

describe("DidResolver: a key the directory lists", () => {
  test("is accepted however soon after the last read it was added, as long as no unknown key was asked for meanwhile (fix 2de3447ee)", async () => {
    const stepArb = fc.record({
      wait: fc.constantFrom(0, 1, 500, REFRESH - 1, REFRESH, REFRESH + 1, 3 * REFRESH),
      add: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 5 }), async (steps) => {
        let now = 0;
        const p = await person();
        const resolver = new DidResolver({ directory: DIR, fetch: p.fetch, now: () => now });
        let latest = p.first;
        expect(await resolver.isCurrentKey(p.did, latest)).toBe(true);
        for (const step of steps) {
          now += step.wait;
          if (step.add) latest = await p.add();
          expect(await resolver.isCurrentKey(p.did, latest)).toBe(true);
          expect(await resolver.isKeyOf(p.did, latest, 0)).toBe(true);
          expect(await resolver.isCurrentKey(p.did, p.first)).toBe(true);
        }
      }),
      { numRuns: 30 },
    );
  });
});
