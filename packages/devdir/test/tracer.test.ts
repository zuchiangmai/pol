// The thinnest path through pol, end to end over HTTP: make a did:zu on a
// directory, sign a record with its key, deliver it to a city's host, and
// read it back on another device that knows only the DID and checks
// everything itself. Then add a second device's key and sign from there.

import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, listen, Storage } from "@pol/host";
import {
  type AuditEntry,
  bodyCid,
  bodyMatches,
  createGenesis,
  DidResolver,
  decode,
  diffWithHost,
  encode,
  type Header,
  nextAt,
  randomKey,
  randomRotationSecret,
  randomSecretKey,
  readDidDocument,
  recordCid,
  recordCidOfId,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  updateOperation,
  type Value,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MemoryDirectory } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

let dirServer: Server;
let hostServer: Server;
let root: string;
let storage: Storage;
let directory: string;
let host: string;

beforeAll(async () => {
  const dir = new MemoryDirectory();
  dirServer = await listen(dir.handler, 0);
  directory = url(dirServer);
  root = mkdtempSync(join(tmpdir(), "pol-tracer-"));
  storage = new Storage(root);
  // refreshMs 0: the host looks again as soon as it meets a key it does not know
  const keys = new DidResolver({ directory, refreshMs: 0 });
  hostServer = await listen(createHandler({ storage, keys }), 0);
  host = `${url(hostServer)}/.well-known/zu-recs`;
});

afterAll(async () => {
  await new Promise<void>((r) => hostServer.close(() => r()));
  await new Promise<void>((r) => dirServer.close(() => r()));
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

async function deliver(header: Header, body: ValueMap): Promise<Record<string, Value>> {
  const request = encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } });
  const res = await fetch(host, { method: "POST", body: request.slice(), headers: { "content-type": "application/cbor" } });
  expect(res.status).toBe(200);
  return (decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, Value> }).stat;
}

test("make a DID, sign on one device, read and check on another, add a device", async () => {
  // Device A makes an identity: a Zu signing key it keeps, and a rotation key the person saves.
  const deviceA = secretKeySigner(randomSecretKey());
  const rotation = rotationKey("p256", randomRotationSecret("p256"));
  const { did, op } = await createGenesis({ rotation, zuKeys: [deviceA.pub], handles: ["alice.pol.test"] });
  await submitOperation(directory, did, op);

  const doc = await (await fetch(`${directory}/${did}`)).json();
  expect(readDidDocument(doc, did)).toEqual({ did, keys: [deviceA.pub], handles: ["alice.pol.test"], services: {} });

  // Device A writes an event for the city and delivers it.
  const body = { title: "读书会", starts: 1794614400000 };
  const event = await signRecord(
    { by: did, to: CITY, type: "ev/event", key: randomKey(), at: nextAt(Date.now(), []), body: bodyCid(body) },
    deviceA,
  );
  expect(await deliver(event, body)).toEqual({ [recordCid(event).toString()]: "ok" });

  // Device B knows only the DID. It asks the host, and believes nothing it was told.
  const reader = new DidResolver({ directory });
  const answer = decode(new Uint8Array(await (await fetch(`${host}?by=${did}&type=ev/event`)).arrayBuffer())) as {
    recs: Header[];
    blocks: Record<string, ValueMap>;
  };
  expect(answer.recs).toHaveLength(1);
  const [got] = answer.recs as [Header];
  expect(await verifyRecord(got, { isKeyOf: (by, pub, at) => reader.isKeyOf(by, pub, at) })).toMatchObject({ ok: true });
  const gotBody = answer.blocks[(got.body as NonNullable<Header["body"]>).toString()] as ValueMap;
  expect(bodyMatches(got, encode(gotBody))).toBe(true);
  expect(gotBody).toEqual(body);

  // A second device gets its own Zu signing key, added with the rotation key.
  const deviceC = secretKeySigner(randomSecretKey());
  await submitOperation(directory, did, await updateOperation(op, { zuKeys: [deviceA.pub, deviceC.pub] }, rotation));
  const note = { text: "到了" };
  const fromC = await signRecord(
    { by: did, type: "ev/note", key: randomKey(), at: nextAt(Date.now(), [], event.at), body: bodyCid(note) },
    deviceC,
  );
  expect(await deliver(fromC, note)).toEqual({ [recordCid(fromC).toString()]: "ok" });

  // A key that was never added is refused.
  const intruder = secretKeySigner(randomSecretKey());
  const forged = await signRecord({ by: did, type: "ev/note", key: randomKey(), at: Date.now(), body: bodyCid(note) }, intruder);
  expect(await deliver(forged, note)).toEqual({ [recordCid(forged).toString()]: "bad" });

  // Device B holds nothing yet; comparing with the host (zu-diff) names exactly the two records it lacks.
  const { need, have } = await diffWithHost(host.replace("zu-recs", "zu-diff"), { by: did }, []);
  expect(have).toEqual([]);
  expect(need.map((id) => recordCidOfId(id).toString()).sort()).toEqual([recordCid(event).toString(), recordCid(fromC).toString()].sort());

  const all = decode(new Uint8Array(await (await fetch(`${host}?by=${did}&type=ev/*`)).arrayBuffer())) as { recs: Header[] };
  expect(all.recs.map((h) => recordCid(h).toString()).sort()).toEqual([recordCid(event).toString(), recordCid(fromC).toString()].sort());
});

test("the directory refuses a genesis that does not make the DID it is sent to, and an update not signed by a rotation key", async () => {
  const rotation = rotationKey("k256", randomRotationSecret("k256"));
  const { did, op } = await createGenesis({ rotation, zuKeys: [secretKeySigner(randomSecretKey()).pub] });
  await expect(submitOperation(directory, "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", op)).rejects.toThrow(/does not make this DID/);
  await submitOperation(directory, did, op);
  const thief = rotationKey("k256", randomRotationSecret("k256"));
  await expect(submitOperation(directory, did, await updateOperation(op, { zuKeys: [] }, thief))).rejects.toThrow(/rotation key/);
});

test("an operation the directory takes can be kept and taken back, with its time", async () => {
  const kept: AuditEntry[] = [];
  const first = new MemoryDirectory(
    () => Date.parse("2026-11-01T00:00:00Z"),
    (entry) => kept.push(JSON.parse(JSON.stringify(entry)) as AuditEntry),
  );
  const rotation = rotationKey("k256", randomRotationSecret("k256"));
  const { did, op } = await createGenesis({ rotation, zuKeys: [secretKeySigner(randomSecretKey()).pub] });
  expect(first.submit(did, op as unknown as ValueMap)).toBeUndefined();

  const second = new MemoryDirectory();
  expect(kept.map((entry) => second.replay(entry))).toEqual([undefined]);
  expect(second.log(did)).toEqual(first.log(did));
  expect(second.replay({ ...(kept[0] as AuditEntry), did: "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa" })).toMatch(/does not make this DID/);
});
