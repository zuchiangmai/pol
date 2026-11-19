// GET /export of the development directory, as did:plc's directory gives it:
// with a numeric `after`, the operations numbered after it in the order they
// were taken, one JSON line each, `count` at a time; with none, the older form
// without numbers.

import { createGenesis, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner } from "@pol/zu";
import { expect, test } from "vitest";
import { MemoryDirectory } from "../src/index.ts";

const lines = async (res: Response): Promise<Record<string, unknown>[]> =>
  (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

test("export gives the operations in the order taken, numbered, a page at a time", async () => {
  const dir = new MemoryDirectory();
  const dids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const { did, op } = await createGenesis({
      rotation: rotationKey("p256", randomRotationSecret("p256")),
      zuKeys: [secretKeySigner(randomSecretKey()).pub],
    });
    expect(dir.submit(did, op)).toBeUndefined();
    dids.push(did);
  }
  const get = (query: string) => dir.handler(new Request(`http://dir.example/export${query}`));

  const first = await get("?after=0&count=2");
  expect(first.headers.get("content-type")).toBe("application/jsonlines");
  expect(first.headers.get("access-control-allow-origin")).toBe("*");
  const page = await lines(first);
  expect(page.map((l) => [l.seq, l.did, l.type])).toEqual([
    [1, dids[0], "sequenced_op"],
    [2, dids[1], "sequenced_op"],
  ]);
  expect(Object.keys(page[0] ?? {}).sort()).toEqual(["cid", "createdAt", "did", "operation", "seq", "type"]);
  expect((await lines(await get("?after=2"))).map((l) => l.seq)).toEqual([3]);
  expect(await lines(await get("?after=3"))).toEqual([]);

  // No `after`: the older form, by time, without numbers.
  const old = await lines(await get(""));
  expect(old.map((l) => l.did)).toEqual(dids);
  expect(old[0]?.seq).toBeUndefined();
  expect(old[0]?.nullified).toBe(false);

  expect((await get("?count=0")).status).toBe(400);
  expect((await get("?after=yesterday")).status).toBe(400);
});
