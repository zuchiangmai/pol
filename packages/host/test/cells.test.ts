import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorize,
  blobRef,
  Cid,
  cellCid,
  decode,
  decodeCell,
  encode,
  joinVv,
  randomSecretKey,
  type StateCell,
  secretKeySigner,
  signCell,
  tickVv,
  type ValueMap,
  type VersionVector,
  vvOrder,
} from "@pol/zu";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { blobSize, createHandler, deliverCells, newNonceStore, putBlob, Storage, staticKeys } from "../src/index.ts";

const ALICE = "did:web:alice.example";
const BOB = "did:web:bob.example";
const ORIGIN = "https://host.example";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-host-cells-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function postCells(handler: (req: Request) => Promise<Response>, cells: readonly StateCell[]) {
  const res = await handler(
    new Request(`${ORIGIN}/.well-known/zu-cells`, {
      method: "POST",
      headers: { "content-type": "application/cbor" },
      body: encode({ cells: cells.map((c) => encode(c)) }) as Uint8Array<ArrayBuffer>,
    }),
  );
  return { status: res.status, body: decode(new Uint8Array(await res.arrayBuffer())) as ValueMap };
}

async function getCells(handler: (req: Request) => Promise<Response>, query: string, authHeader?: string) {
  const headers: Record<string, string> = {};
  if (authHeader !== undefined) headers.authorization = authHeader;
  const res = await handler(new Request(`${ORIGIN}/.well-known/zu-cells?${query}`, { method: "GET", headers }));
  const raw = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    body: res.status === 200 ? (decode(raw) as ValueMap) : new TextDecoder().decode(raw),
  };
}

describe("host StateCell antichain storage and zu-cells endpoint", () => {
  it("replaces dominated versions in place so 100 sequential writes leave 1 row", async () => {
    const storage = new Storage(tempDir());
    const phone = secretKeySigner(randomSecretKey());
    const keys = staticKeys({ [ALICE]: [phone.pub] });
    const nonces = newNonceStore();
    const handler = createHandler({ storage, keys, nonces, origins: [ORIGIN] });

    let vv: VersionVector = {};
    let lastCell!: StateCell;
    for (let i = 1; i <= 100; i++) {
      vv = tickVv(vv, phone.pub);
      const cell = await signCell(
        {
          by: ALICE,
          slot: "desktop",
          vv,
          at: 1_700_000_000_000 + i,
          kv: 1,
          box: new Uint8Array([i & 0xff]),
        },
        phone,
      );
      lastCell = cell;
      const res = await postCells(handler, [cell]);
      expect(res.status).toBe(200);
      expect((res.body.stat as Record<string, string>)[cellCid(cell).toString()]).toBe("ok");
    }

    const auth = await authorize(ALICE, `${ORIGIN}/.well-known/zu-cells?by=${encodeURIComponent(ALICE)}`, phone);
    const got = await getCells(handler, `by=${encodeURIComponent(ALICE)}`, auth);
    expect(got.status).toBe(200);
    const list = (got.body as ValueMap).cells as Uint8Array[];
    expect(list).toHaveLength(1);
    const first = list[0];
    if (!first) throw new Error("missing cell");
    const decoded = decodeCell(first) as StateCell;
    expect(decoded.vv).toEqual(lastCell.vv);
    expect(Number((got.body as ValueMap).seq)).toBe(100);
    storage.close();
  });

  it("drops stale dominated packets, keeps concurrent siblings, and collapses back to 1 row on merge", async () => {
    const storage = new Storage(tempDir());
    const phone = secretKeySigner(randomSecretKey());
    const laptop = secretKeySigner(randomSecretKey());
    const keys = staticKeys({ [ALICE]: [phone.pub, laptop.pub] });
    const nonces = newNonceStore();
    const handler = createHandler({ storage, keys, nonces, origins: [ORIGIN] });

    const baseVv = tickVv({}, phone.pub);
    const base = await signCell({ by: ALICE, slot: "apps", vv: baseVv, at: 1000, kv: 1, box: new Uint8Array([1]) }, phone);
    await postCells(handler, [base]);

    const phoneNext = await signCell(
      { by: ALICE, slot: "apps", vv: tickVv(baseVv, phone.pub), at: 1010, kv: 1, box: new Uint8Array([2]) },
      phone,
    );
    const laptopNext = await signCell(
      { by: ALICE, slot: "apps", vv: tickVv(baseVv, laptop.pub), at: 1012, kv: 1, box: new Uint8Array([3]) },
      laptop,
    );

    const r1 = await postCells(handler, [phoneNext, laptopNext]);
    expect((r1.body.stat as Record<string, string>)[cellCid(phoneNext).toString()]).toBe("ok");
    expect((r1.body.stat as Record<string, string>)[cellCid(laptopNext).toString()]).toBe("ok");

    const staleRes = await postCells(handler, [base]);
    expect((staleRes.body.stat as Record<string, string>)[cellCid(base).toString()]).toBe("dominated");

    const auth1 = await authorize(ALICE, `${ORIGIN}/.well-known/zu-cells`, phone);
    const concurrent = await getCells(handler, `by=${encodeURIComponent(ALICE)}&slot=apps`, auth1);
    expect(concurrent.status).toBe(200);
    const seqConcurrent = Number((concurrent.body as ValueMap).seq);
    expect(((concurrent.body as ValueMap).cells as Uint8Array[]).length).toBe(2);

    const mergedVv = tickVv(joinVv(phoneNext.vv, laptopNext.vv), phone.pub);
    const merged = await signCell({ by: ALICE, slot: "apps", vv: mergedVv, at: 1020, kv: 1, box: new Uint8Array([4]) }, phone);
    const rMerge = await postCells(handler, [merged]);
    expect((rMerge.body.stat as Record<string, string>)[cellCid(merged).toString()]).toBe("ok");

    const auth2 = await authorize(ALICE, `${ORIGIN}/.well-known/zu-cells`, phone);
    const afterDelta = await getCells(handler, `by=${encodeURIComponent(ALICE)}&after=${seqConcurrent}`, auth2);
    expect(afterDelta.status).toBe(200);
    const deltaList = (afterDelta.body as ValueMap).cells as Uint8Array[];
    expect(deltaList).toHaveLength(1);
    const firstDelta = deltaList[0];
    if (!firstDelta) throw new Error("missing delta cell");
    expect((decodeCell(firstDelta) as StateCell).vv).toEqual(mergedVv);

    const auth3 = await authorize(ALICE, `${ORIGIN}/.well-known/zu-cells`, phone);
    const full = await getCells(handler, `by=${encodeURIComponent(ALICE)}`, auth3);
    expect(((full.body as ValueMap).cells as Uint8Array[]).length).toBe(1);
    storage.close();
  });

  it("enforces owner current-key authentication on GET zu-cells", async () => {
    const storage = new Storage(tempDir());
    const alice = secretKeySigner(randomSecretKey());
    const bob = secretKeySigner(randomSecretKey());
    let aliceActive = true;
    const keys = {
      isKeyOf: (by: string, pub: string) => (by === ALICE && pub === alice.pub) || (by === BOB && pub === bob.pub),
      isCurrentKey: (by: string, pub: string) => (by === ALICE && pub === alice.pub && aliceActive) || (by === BOB && pub === bob.pub),
    };
    const nonces = newNonceStore();
    const handler = createHandler({ storage, keys, nonces, origins: [ORIGIN] });

    const cell = await signCell({ by: ALICE, slot: "secret", vv: tickVv({}, alice.pub), at: 1000, kv: 1, box: new Uint8Array([7]) }, alice);
    await postCells(handler, [cell]);

    const anon = await getCells(handler, `by=${encodeURIComponent(ALICE)}`);
    expect(anon.status).toBe(401);

    const bobAuth = await authorize(BOB, `${ORIGIN}/.well-known/zu-cells`, bob);
    const forbidden = await getCells(handler, `by=${encodeURIComponent(ALICE)}`, bobAuth);
    expect(forbidden.status).toBe(403);

    aliceActive = false;
    const revokedAuth = await authorize(ALICE, `${ORIGIN}/.well-known/zu-cells`, alice);
    const revoked = await getCells(handler, `by=${encodeURIComponent(ALICE)}`, revokedAuth);
    expect(revoked.status).toBe(401);
    storage.close();
  });

  it("keeps blobs alive while referenced by a live cell and discards them on tombstone or forget", async () => {
    const storage = new Storage(tempDir());
    const alice = secretKeySigner(randomSecretKey());
    const keys = staticKeys({ [ALICE]: [alice.pub] });
    const opts = { storage, keys };

    const blobBytes = new Uint8Array([10, 20, 30, 40, 50]);
    const ref = blobRef(blobBytes, "application/octet-stream");
    const v1 = await signCell(
      { by: ALICE, slot: "notes", vv: tickVv({}, alice.pub), at: 1000, kv: 1, box: new Uint8Array([1]), blobs: [ref] },
      alice,
    );
    const d1 = await deliverCells(opts, { cells: [encode(v1)] });
    expect(d1[cellCid(v1).toString()]).toBe("ok");

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(blobBytes);
        c.close();
      },
    });
    const uploaded = await putBlob(opts, Cid.fromBytes(ref.ref.bytes), stream, blobBytes.length);
    expect(uploaded).toBe("stored");
    expect(blobSize(storage.root, ref.ref)).toBe(blobBytes.length);

    const v2 = await signCell({ by: ALICE, slot: "notes", vv: tickVv(v1.vv, alice.pub), at: 1010, kv: 1, box: null }, alice);
    const d2 = await deliverCells(opts, { cells: [encode(v2)] });
    expect(d2[cellCid(v2).toString()]).toBe("ok");
    expect(blobSize(storage.root, ref.ref)).toBeUndefined();

    const replayV1 = await deliverCells(opts, { cells: [encode(v1)] });
    expect(replayV1[cellCid(v1).toString()]).toBe("dominated");

    storage.forget(ALICE);
    expect(storage.catalog.listCells(ALICE, 0).cells).toHaveLength(0);
    storage.close();
  });

  it("maintains the antichain invariant under arbitrary randomized multi-device delivery orders", async () => {
    const signers = [secretKeySigner(randomSecretKey()), secretKeySigner(randomSecretKey()), secretKeySigner(randomSecretKey())] as const;
    const keys = staticKeys({ [ALICE]: signers.map((s) => s.pub) });

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            actor: fc.integer({ min: 0, max: 2 }),
            baseIdx: fc.integer({ min: -1, max: 15 }),
          }),
          { minLength: 1, maxLength: 16 },
        ),
        fc.shuffledSubarray([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], { minLength: 1 }),
        async (ops, order) => {
          const storage = new Storage(tempDir());
          try {
            const created: StateCell[] = [];
            for (let i = 0; i < ops.length; i++) {
              const op = ops[i];
              if (!op) continue;
              const signer = signers[op.actor] ?? signers[0];
              const base = op.baseIdx >= 0 && created.length > 0 ? created[op.baseIdx % created.length] : undefined;
              const prevVv = base ? base.vv : {};
              const vv = tickVv(prevVv, signer.pub);
              const cell = await signCell({ by: ALICE, slot: "rand", vv, at: 2000 + i, kv: 1, box: new Uint8Array([i & 0xff]) }, signer);
              created.push(cell);
            }
            const delivered: StateCell[] = [];
            for (const rawIdx of order) {
              const cell = created[rawIdx % created.length];
              if (!cell) continue;
              delivered.push(cell);
              await deliverCells({ storage, keys }, { cells: [encode(cell)] });

              const stored = storage.catalog.listCells(ALICE, 0, "rand").cells.map((b) => decodeCell(b) as StateCell);
              for (let a = 0; a < stored.length; a++) {
                const sa = stored[a];
                if (!sa) continue;
                for (let b = a + 1; b < stored.length; b++) {
                  const sb = stored[b];
                  if (sb) expect(vvOrder(sa.vv, sb.vv)).toBe("concurrent");
                }
              }
              for (const seen of delivered) {
                expect(stored.some((s) => vvOrder(s.vv, seen.vv) === "equal" || vvOrder(s.vv, seen.vv) === "dominates")).toBe(true);
              }
            }
          } finally {
            storage.close();
          }
        },
      ),
      { numRuns: 20 },
    );
  });
});
