import fc from "fast-check";
import { beforeAll, describe, expect, test } from "vitest";
import {
  type AuditEntry,
  createGenesis,
  operationCid,
  type PlcOperation,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  submitOperation,
  toMultikey,
  updateOperation,
} from "../src/index.ts";

const DIR = "https://plc.test";
const CHAIN = 4;

let did = "";
const chain: PlcOperation[] = [];
let stray: PlcOperation;

beforeAll(async () => {
  const rotation = rotationKey("p256", randomRotationSecret("p256"));
  const keys = Array.from({ length: CHAIN + 1 }, () => toMultikey(publicKeyOf(randomSecretKey())));
  const made = await createGenesis({ rotation, zuKeys: [keys[0] as string] });
  did = made.did;
  chain.push(made.op);
  for (let i = 1; i < CHAIN; i++)
    chain.push(await updateOperation(chain[i - 1] as PlcOperation, { zuKeys: keys.slice(0, i + 1) }, rotation));
  stray = await updateOperation(chain[0] as PlcOperation, { zuKeys: [keys[CHAIN] as string] }, rotation);
});

type Audit = "honest" | "forged" | "missing" | "garbled";

function refusing(status: number, accepted: number, audit: Audit): typeof fetch {
  const log: AuditEntry[] = chain.slice(0, accepted).map((operation, i) => ({
    did,
    operation: audit === "forged" && i === 0 ? { ...operation, sig: (chain[1] as PlcOperation).sig } : operation,
    cid: operationCid(operation),
    nullified: false,
    createdAt: new Date(Date.parse("2026-12-01T00:00:00Z") + i * 60_000).toISOString(),
  }));
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") return new Response("refused", { status });
    if (audit === "missing") return new Response("not found", { status: 404 });
    if (audit === "garbled") return Response.json({ log });
    return Response.json(log);
  }) as typeof fetch;
}

describe("submitting a PLC operation the directory refuses", () => {
  test("is taken as done exactly when the refusal is a 400 or 409 and a valid audit log holds the operation as its genesis or its head (fix 5423ccfc0)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(400, 409, 401, 403, 404, 429, 500, 503),
        fc.integer({ min: 1, max: CHAIN }),
        fc.integer({ min: 0, max: CHAIN }),
        fc.constantFrom<Audit>("honest", "honest", "honest", "forged", "missing", "garbled"),
        async (status, accepted, pick, audit) => {
          const op = pick === CHAIN ? stray : (chain[pick] as PlcOperation);
          const committed = pick === 0 || pick === accepted - 1;
          const done = (status === 400 || status === 409) && audit === "honest" && committed && pick < CHAIN;
          const sent = submitOperation(DIR, did, op, refusing(status, accepted, audit));
          if (done) await expect(sent).resolves.toBeUndefined();
          else await expect(sent).rejects.toThrow(`the directory refused the operation: ${status}`);
        },
      ),
      { numRuns: 120 },
    );
  });
});
