// A host that writes until it is killed, for storage.test.ts: delivers records of several people, one request at a
// time, and tells its parent once some are written. Usage: node storage-writer.ts <data folder>

import { bodyCid, decode, encode, fromHex, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { deliver, Storage, staticKeys } from "../src/index.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("usage: storage-writer.ts <data folder>");
// RFC 8032 test key: public, never for real data.
const key = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const people = ["a", "b", "c", "d"].map((c) => `did:zu:${c.repeat(24)}`);
const storage = new Storage(root);
const keys = staticKeys(Object.fromEntries(people.map((did) => [did, [key.pub]])));

for (let round = 0; ; round++) {
  const recs = [];
  const blocks: Record<string, ValueMap> = {};
  for (const by of people) {
    const body = { round, by };
    recs.push(
      await signRecord({ by, to: CITY, type: "ev/note", key: `r${round % 50}`, at: 1794528000000 + round, body: bodyCid(body) }, key),
    );
    blocks[bodyCid(body).toString()] = body;
  }
  await deliver({ storage, keys }, decode(encode({ recs, blocks })));
  if (round === 20) process.send?.("written");
}
