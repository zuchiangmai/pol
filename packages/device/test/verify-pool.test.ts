import { type Header, randomSecretKey, secretKeySigner, signRecord } from "@pol/zu";
import { expect, test } from "vitest";
import { VerifyPool, type VerifyWorkerLike } from "../src/verify-pool.ts";

async function signedHeaders(count: number): Promise<Header[]> {
  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const out: Header[] = [];
  for (let i = 0; i < count; i++) {
    out.push(
      await signRecord(
        {
          by: "did:zu:alice",
          to: "did:zu:city",
          type: "ev/event",
          key: `ev-${i}`,
          at: 1_000 + i,
          body: null,
        },
        signer,
      ),
    );
  }
  return out;
}

test("VerifyPool scales worker spawns lazily with batch size instead of eagerly spawning max workers", async () => {
  let spawned = 0;
  const makeWorker = (): VerifyWorkerLike => {
    spawned += 1;
    const worker: VerifyWorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage(req) {
        queueMicrotask(() => {
          worker.onmessage?.({
            data: { id: req.id, verdicts: req.headers.map(() => null) },
          } as MessageEvent);
        });
      },
      terminate() {},
    };
    return worker;
  };

  const pool = new VerifyPool({ size: 4, cores: 8, dev: true, createWorker: makeWorker });
  try {
    const small = await signedHeaders(12);
    expect(await pool.check(small)).toHaveLength(12);
    expect(spawned).toBe(1);

    const medium = await signedHeaders(64);
    expect(await pool.check(medium)).toHaveLength(64);
    expect(spawned).toBe(2);
  } finally {
    pool.close();
  }
});
