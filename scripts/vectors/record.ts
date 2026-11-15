// Writes vectors/record.json with the reference implementation in packages/zu.
// The pieces a record is made of (DRISL, CIDs, Ed25519, multikeys) are pinned by
// vectors that do not come from this code; this file pins how they combine.
//
// Run: node scripts/vectors/record.ts

import { writeFileSync } from "node:fs";
import {
  bodyCid,
  type Cid,
  encode,
  fromHex,
  type Header,
  recordCid,
  secretKeySigner,
  signMap,
  signRecord,
  toHex,
  toJson,
  type ValueMap,
} from "../../packages/zu/src/index.ts";

const root = new URL("../../", import.meta.url);

// RFC 8032 7.1 TEST 1 and TEST 2 secret keys: public test keys, never used for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const stranger = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));

const BY = "did:zu:ewvi7nxzyoun6zhxrhs64oiz"; // specs/path.md
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb"; // specs/record.md
const T = 1794528000000; // specs/record.md

const body: ValueMap = { title: "读书会", starts: T + 86_400_000 };
const body2: ValueMap = { title: "读书会（改期）", starts: T + 2 * 86_400_000 };

type Named = { name: string; header: Header };
const show = ({ name, header }: Named) => ({
  name,
  cid: recordCid(header).toString(),
  hex: toHex(encode(header)),
  json: toJson(header),
});

// ---------------------------------------------------------------- valid
const first = await signRecord({ by: BY, to: CITY, type: "ev/event", key: "kx7q2m5v4tbn3hpw", at: T, body: bodyCid(body) }, alice);
const update = await signRecord(
  { by: BY, to: CITY, type: "ev/event", key: "kx7q2m5v4tbn3hpw", at: T + 1, prev: [recordCid(first)], body: bodyCid(body2) },
  alice,
);
const removal = await signRecord(
  { by: BY, to: CITY, type: "ev/event", key: "kx7q2m5v4tbn3hpw", at: T + 2, prev: [recordCid(update)], body: null },
  alice,
);
const profile = await signRecord({ by: BY, type: "id/profile", key: "self", at: T, body: bodyCid({ name: "Alice" }) }, alice);
const extra = (await signMap(
  {
    $type: "record",
    v: 1,
    by: BY,
    type: "ev/note",
    key: "n2b4",
    at: T,
    prev: [],
    body: bodyCid({ text: "hi" }),
    pub: alice.pub,
    "x-later": "a field this version does not define",
  },
  alice,
)) as Header;

const valid: Named[] = [
  { name: "a first record for a city", header: first },
  { name: "an update that follows it", header: update },
  { name: "a removal that follows the update", header: removal },
  { name: "a record meant for no city", header: profile },
  { name: "a header field this version does not define is kept and signed", header: extra },
];

// -------------------------------------------------------------- invalid
async function signRaw(fields: ValueMap, signer = alice): Promise<Header> {
  return (await signMap({ $type: "record", v: 1, pub: signer.pub, ...fields }, signer)) as Header;
}
const base = { by: BY, type: "ev/note", key: "n2b4", at: T, prev: [] as Cid[], body: bodyCid({ text: "hi" }) };
const [lo, hi] = [recordCid(first), recordCid(profile)].sort((a, b) => a.compare(b)) as [Cid, Cid];

const flipped = { ...profile, sig: profile.sig.slice() };
(flipped.sig as Uint8Array)[0] = ((flipped.sig as Uint8Array)[0] as number) ^ 1;

const invalid: (Named & { invalid: string })[] = [
  {
    name: "$type is auth",
    invalid: "shape",
    header: (await signMap({ ...base, $type: "auth", v: 1, pub: alice.pub }, alice)) as unknown as Header,
  },
  {
    name: "v is 2",
    invalid: "shape",
    header: (await signMap({ ...base, $type: "record", v: 2, pub: alice.pub }, alice)) as unknown as Header,
  },
  { name: "body is a string", invalid: "shape", header: await signRaw({ ...base, body: "bafy" }) },
  { name: "by is a did:plc", invalid: "did", header: await signRaw({ ...base, by: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" }) },
  { name: "type is not lowercase", invalid: "path", header: await signRaw({ ...base, type: "Ev/note" }) },
  { name: "key is ..", invalid: "path", header: await signRaw({ ...base, key: ".." }) },
  { name: "prev is not sorted", invalid: "prev", header: await signRaw({ ...base, at: T + 5, prev: [hi, lo] }) },
  { name: "prev lists one record twice", invalid: "prev", header: await signRaw({ ...base, at: T + 5, prev: [lo, lo] }) },
  { name: "a bit of the signature flipped", invalid: "sig", header: flipped },
  { name: "signed by a key that is not one of the DID's", invalid: "pub", header: await signRaw(base, stranger) },
  { name: "at is not after the record it follows", invalid: "at", header: await signRaw({ ...base, at: T, prev: [recordCid(first)] }) },
];

// ------------------------------------------------- which record a path refers to
// A, then B and C written concurrently after A (B later than C), then D after both,
// then E removing D. The held sets below are prefixes of this history.
const P = { by: BY, type: "ev/plan", key: "p1" };
const A = await signRecord({ ...P, at: T, body: bodyCid({ n: 1 }) }, alice);
const B = await signRecord({ ...P, at: T + 3, prev: [recordCid(A)], body: bodyCid({ n: 2 }) }, alice);
const C = await signRecord({ ...P, at: T + 2, prev: [recordCid(A)], body: bodyCid({ n: 3 }) }, alice);
const D = await signRecord({ ...P, at: T + 4, prev: [recordCid(B), recordCid(C)], body: bodyCid({ n: 4 }) }, alice);
const E = await signRecord({ ...P, at: T + 5, prev: [recordCid(D)], body: null }, alice);
const cid = (h: Header) => recordCid(h).toString();
const history = { A, B, C, D, E };

const resolve = [
  { name: "one record", held: ["A"], current: ["A"], refers_to: "A" },
  { name: "two concurrent records: the greater at wins, both stay current", held: ["A", "B", "C"], current: ["B", "C"], refers_to: "B" },
  { name: "a record that follows both concurrent ones replaces them", held: ["A", "B", "C", "D"], current: ["D"], refers_to: "D" },
  { name: "a removal: the path refers to no record", held: ["A", "B", "C", "D", "E"], current: ["E"], refers_to: null },
  { name: "D held without B and C: A is not known to be replaced", held: ["A", "D"], current: ["D", "A"], refers_to: "D" },
];

writeFileSync(
  new URL("vectors/record.json", root),
  `${JSON.stringify(
    {
      about:
        "Signed records (specs/record.md). Written by scripts/vectors/record.ts with packages/zu. The Zu signing keys of each DID are under keys; a record signed with any other key is not the DID's. For the at rule, the records held are the valid ones.",
      keys: { [BY]: [alice.pub] },
      bodies: [body, body2].map((b) => ({ cid: bodyCid(b).toString(), hex: toHex(encode(b)), json: toJson(b) })),
      valid: valid.map(show),
      invalid: invalid.map((v) => ({ ...show(v), invalid: v.invalid })),
      resolve: {
        records: Object.fromEntries(Object.entries(history).map(([k, h]) => [k, { cid: cid(h), hex: toHex(encode(h)) }])),
        path: { by: P.by, type: P.type, key: P.key },
        cases: resolve,
      },
    },
    null,
    2,
  )}\n`,
);
console.log("wrote vectors/record.json");
