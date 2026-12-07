import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyCid, type Cid, decode, encode, fromHex, type Header, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { deliver, type HostOptions, LiveBus, query, Storage, staticKeys } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;
const MAX_BODY = 128;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const lengthArb = fc.oneof(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 100, max: 140 }), fc.integer({ min: 200, max: 400 }));

test("a version whose inline body is too large is answered big and leaves what the host answers, publishes and reports exactly as it was; every other version becomes the current one with its body (fix ce6b35dc1)", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(lengthArb, { minLength: 1, maxLength: 4 }), async (lengths) => {
      const root = mkdtempSync(join(tmpdir(), "pol-deliver-prop-"));
      dirs.push(root);
      const storage = new Storage(root);
      try {
        const live = new LiveBus();
        const published: unknown[] = [];
        const kept: string[] = [];
        const stop = live.listen({}, (event) => published.push(event));
        const opts: HostOptions = {
          storage,
          keys: staticKeys({ [ALICE]: [alice.pub] }),
          maxBodyBytes: MAX_BODY,
          live,
          kept: (_header, cid) => kept.push(cid.toString()),
        };
        let current: { readonly id: string; readonly cid: Cid; readonly body: ValueMap } | undefined;
        let accepted = 0;
        for (const [i, length] of lengths.entries()) {
          const body: ValueMap = { title: "x".repeat(length), n: i };
          const header: Header = await signRecord(
            { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T + i, prev: current ? [current.cid] : [], body: bodyCid(body) },
            alice,
          );
          const cid = recordCid(header);
          const id = cid.toString();
          const answer = await deliver(opts, decode(encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } })));
          const tooLarge = encode(body).length > MAX_BODY;
          expect(answer).toEqual({ [id]: tooLarge ? "big" : "ok" });
          if (!tooLarge) {
            current = { id, cid, body };
            accepted += 1;
          }
          expect(storage.lookup(id) !== undefined).toBe(!tooLarge);
          const held = query(storage, { by: ALICE, type: "ev/event" });
          expect(held.recs.map((rec) => recordCid(rec).toString())).toEqual(current ? [current.id] : []);
          expect(held.blocks).toEqual(current ? { [bodyCid(current.body).toString()]: current.body } : undefined);
          expect(published).toHaveLength(accepted);
          expect(kept).toHaveLength(accepted);
          if (current) expect(kept[kept.length - 1]).toBe(current.id);
        }
        stop();
      } finally {
        storage.close();
      }
    }),
    { numRuns: 25 },
  );
});
