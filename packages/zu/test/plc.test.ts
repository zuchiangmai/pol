import { createPublicKey, verify as osslVerify } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { describe, expect, test } from "vitest";
import {
  type AuditEntry,
  checkLog,
  createGenesis,
  didOfGenesis,
  genesisOf,
  keyHistory,
  operationCid,
  type PlcOperation,
  parseDidKey,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  readDidDocument,
  renderDocument,
  rotationKey,
  submitOperation,
  toDidKey,
  toMultikey,
  unsignedBytes,
  updateOperation,
  verifyOperation,
  wasKeyAt,
  zuFragment,
} from "../src/index.ts";
import { vector, vectorDir } from "./vectors.ts";

const real = vectorDir("upstream/plc-directory/").map((f) => ({
  did: f.replace(/\.json$/, ""),
  log: vector<AuditEntry[]>(`upstream/plc-directory/${f}`),
}));

describe("real did:plc audit logs (did:zu is did:plc v0.3.0 under another name)", () => {
  for (const { did, log } of real) {
    test(`${did}: ${log.length} operations check`, () => {
      expect(didOfGenesis(log[0]?.operation as PlcOperation, "plc")).toBe(did);
      for (const e of log) expect(operationCid(e.operation as PlcOperation)).toBe(e.cid);
      expect(checkLog(did, log)).toEqual({ ok: true });
    });
  }

  test("a log with a legacy create genesis is among them", () => {
    expect(real.some(({ log }) => log[0]?.operation.type === "create")).toBe(true);
  });

  const [first] = real.filter(({ log }) => log.length > 2);
  if (!first) throw new Error("vectors missing");
  const tamper = (f: (log: AuditEntry[]) => void) => {
    const log = structuredClone(first.log);
    f(log);
    return checkLog(first.did, log);
  };

  test("a changed signature does not check", () => {
    expect(
      tamper((log) => {
        const op = log[1]?.operation as PlcOperation;
        op.sig = (op.sig[0] === "A" ? "B" : "A") + op.sig.slice(1);
        (log[1] as AuditEntry).cid = operationCid(op);
        (log[2]?.operation as PlcOperation).prev = (log[1] as AuditEntry).cid;
      }),
    ).toMatchObject({ ok: false });
  });

  test("an entry that does not hold the operation it names does not check", () => {
    expect(tamper((log) => ((log[1]?.operation as PlcOperation).alsoKnownAs = ["at://someone.else"]))).toMatchObject({ ok: false });
  });

  test("a log under another DID does not check", () => {
    const log = first.log.map((e) => ({ ...e, did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" }));
    expect(checkLog("did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", log)).toMatchObject({ ok: false, why: /genesis does not make/ });
  });
});

describe("did:key", () => {
  test.each([
    ["did:key:zQ3shZc2QzApp2oymGvQbzP8eKheVshBHbU4ZYjeXqwSKEn6N", "k256"],
    ["did:key:zDnaeh9v2RmcMo13Du2d6pjUf5bZwtauYxj3n9dYjw4EZUAR7", "p256"],
    ["did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK", "ed25519"],
  ])("%s is %s and round-trips", (didKey, curve) => {
    const k = parseDidKey(didKey);
    expect(k.curve).toBe(curve);
    expect(toDidKey(k.curve, k.publicKey)).toBe(didKey);
  });
});

describe("rotation keys agree with OpenSSL", () => {
  for (const curve of ["p256", "k256"] as const) {
    test(`${curve}: low-S, 64 bytes r || s, ECDSA over SHA-256`, async () => {
      const secret = randomRotationSecret(curve);
      const key = rotationKey(curve, secret);
      const msg = new TextEncoder().encode("an operation");
      const sig = await key.sign(msg);
      expect(sig).toHaveLength(64);
      const point = (curve === "p256" ? p256 : secp256k1).Point.fromBytes(parseDidKey(key.didKey).publicKey).toBytes(false);
      const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
      const jwk = { kty: "EC", crv: curve === "p256" ? "P-256" : "secp256k1", x: b64(point.slice(1, 33)), y: b64(point.slice(33)) };
      const pub = createPublicKey({ key: jwk, format: "jwk" });
      expect(osslVerify("sha256", msg, { key: pub, dsaEncoding: "ieee-p1363" }, sig)).toBe(true);
    });
  }
});

describe("making a did:zu", () => {
  const signing = randomSecretKey();
  const zuKey = toMultikey(publicKeyOf(signing));

  test("a genesis signed with a P-256 rotation key makes a DID whose log and document check", async () => {
    const rot = rotationKey("p256", randomRotationSecret("p256"));
    const { did, op } = await createGenesis({ rotation: rot, zuKeys: [zuKey], handles: ["alice.4seas.example"] });
    expect(did).toMatch(/^did:zu:[a-z2-7]{24}$/);
    expect(op.verificationMethods).toEqual({ [zuFragment(publicKeyOf(signing))]: `did:key:${zuKey}` });
    expect(verifyOperation(op, [rot.didKey])).toBe(true);

    const log: AuditEntry[] = [{ did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-16T00:00:00.000Z" }];
    expect(checkLog(did, log)).toEqual({ ok: true });
    expect(readDidDocument(renderDocument(did, op), did)).toEqual({ did, keys: [zuKey], handles: ["alice.4seas.example"], services: {} });
    expect(keyHistory(did, log).identity.keys).toEqual([zuKey]);
  });

  test("the same two keys make the same genesis and the same DID again; another key makes neither", async () => {
    for (const curve of ["p256", "k256"] as const) {
      const secret = randomRotationSecret(curve);
      const { did, op } = await createGenesis({ rotation: rotationKey(curve, secret), zuKeys: [zuKey] });
      expect(await genesisOf(did, rotationKey(curve, secret), zuKey)).toEqual(op);
      expect(await genesisOf(did, rotationKey(curve, randomRotationSecret(curve)), zuKey)).toBeUndefined();
      expect(await genesisOf(did, rotationKey(curve, secret), toMultikey(publicKeyOf(randomSecretKey())))).toBeUndefined();
    }
    const rot = randomRotationSecret("p256");
    const named = await createGenesis({ rotation: rotationKey("p256", rot), zuKeys: [zuKey], handles: ["alice.4seas.example"] });
    expect(await genesisOf(named.did, rotationKey("p256", rot), zuKey)).toBeUndefined();
  });

  test("an update replaces the Zu signing key; the old one counts until the update was recorded", async () => {
    const rot = rotationKey("k256", randomRotationSecret("k256"));
    const { did, op } = await createGenesis({ rotation: rot, zuKeys: [zuKey] });
    const newKey = toMultikey(publicKeyOf(randomSecretKey()));
    const next = await updateOperation(op, { zuKeys: [newKey] }, rot);
    const log: AuditEntry[] = [
      { did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-01T00:00:00.000Z" },
      { did, operation: next, cid: operationCid(next), nullified: false, createdAt: "2026-11-10T00:00:00.000Z" },
    ];
    expect(checkLog(did, log)).toEqual({ ok: true });
    const h = keyHistory(did, log);
    expect(h.identity.keys).toEqual([newKey]);
    expect(wasKeyAt(h, zuKey, Date.parse("2026-11-10T00:00:00.000Z"))).toBe(true);
    expect(wasKeyAt(h, zuKey, Date.parse("2026-11-10T00:00:00.001Z"))).toBe(false);
  });

  test("an update signed by a key that is not a rotation key does not check", async () => {
    const rot = rotationKey("p256", randomRotationSecret("p256"));
    const thief = rotationKey("p256", randomRotationSecret("p256"));
    const { did, op } = await createGenesis({ rotation: rot, zuKeys: [zuKey] });
    const next = await updateOperation(op, { zuKeys: [] }, thief);
    const log: AuditEntry[] = [
      { did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-01T00:00:00.000Z" },
      { did, operation: next, cid: operationCid(next), nullified: false, createdAt: "2026-11-02T00:00:00.000Z" },
    ];
    expect(checkLog(did, log)).toMatchObject({ ok: false, why: /not signed by a rotation key/ });
  });

  test("a high-S or padded signature is rejected", async () => {
    const secret = randomRotationSecret("p256");
    const rot = rotationKey("p256", secret);
    const { op } = await createGenesis({ rotation: rot, zuKeys: [zuKey] });
    const sig = new Uint8Array(Buffer.from(op.sig, "base64url"));
    const n = p256.Point.Fn.ORDER;
    let s = 0n;
    for (const b of sig.subarray(32)) s = (s << 8n) | BigInt(b);
    const high = (n - s).toString(16).padStart(64, "0");
    const highSig = Buffer.concat([Buffer.from(sig.subarray(0, 32)), Buffer.from(high, "hex")]).toString("base64url");
    expect(p256.verify(Buffer.from(highSig, "base64url"), unsignedBytes(op), parseDidKey(rot.didKey).publicKey, { lowS: false })).toBe(
      true,
    );
    expect(verifyOperation({ ...op, sig: highSig }, [rot.didKey])).toBe(false);
    expect(verifyOperation({ ...op, sig: `${op.sig}=` }, [rot.didKey])).toBe(false);
  });
});

describe("recovery: nullified operations", () => {
  const signing = toMultikey(publicKeyOf(randomSecretKey()));
  async function forked(recoveryKeyIndex: 0 | 1, hours: number) {
    const recoveryKey = rotationKey("p256", randomRotationSecret("p256"));
    const everyday = rotationKey("p256", randomRotationSecret("p256"));
    const { did, op } = await createGenesis({ rotation: recoveryKey, otherRotationKeys: [everyday.didKey], zuKeys: [signing] });
    const theft = await updateOperation(op, { rotationKeys: [everyday.didKey], zuKeys: [] }, everyday);
    const recovery = await updateOperation(op, { zuKeys: [signing] }, recoveryKeyIndex === 0 ? recoveryKey : everyday);
    const t0 = Date.parse("2026-11-01T00:00:00.000Z");
    const at = (ms: number) => new Date(ms).toISOString();
    const log: AuditEntry[] = [
      { did, operation: op, cid: operationCid(op), nullified: false, createdAt: at(t0) },
      { did, operation: theft, cid: operationCid(theft), nullified: true, createdAt: at(t0 + 3_600_000) },
      { did, operation: recovery, cid: operationCid(recovery), nullified: false, createdAt: at(t0 + 3_600_000 + hours * 3_600_000) },
    ];
    return { did, log };
  }

  test("a key of higher authority undoes an operation within 72 hours", async () => {
    const { did, log } = await forked(0, 71);
    expect(checkLog(did, log)).toEqual({ ok: true });
  });

  test("not after 72 hours", async () => {
    const { did, log } = await forked(0, 73);
    expect(checkLog(did, log)).toMatchObject({ ok: false, why: /72-hour/ });
  });

  test("not by a key of the same or lower authority", async () => {
    const { did, log } = await forked(1, 1);
    expect(checkLog(did, log)).toMatchObject({ ok: false, why: /higher authority/ });
  });
});

describe("submitOperation idempotency", () => {
  test("re-submitting an already accepted genesis or head update succeeds after verifying the audit log, while conflicting or forged logs reject", async () => {
    const rot = rotationKey("p256", randomRotationSecret("p256"));
    const firstKey = toMultikey(publicKeyOf(randomSecretKey()));
    const secondKey = toMultikey(publicKeyOf(randomSecretKey()));
    const { did, op: genesis } = await createGenesis({ rotation: rot, zuKeys: [firstKey] });
    const update = await updateOperation(genesis, { zuKeys: [firstKey, secondKey] }, rot);
    const conflicting = await updateOperation(genesis, { zuKeys: [secondKey] }, rot);

    const log: AuditEntry[] = [];
    const strictDirectoryFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as PlcOperation;
        if (log.length === 0) {
          log.push({
            did,
            operation: body,
            cid: operationCid(body),
            nullified: false,
            createdAt: "2026-12-01T00:00:00.000Z",
          });
          return new Response("", { status: 200 });
        }
        const head = log.at(-1);
        if (body.prev === null || body.prev !== head?.cid) {
          return new Response("MisorderedOperationError", { status: 400 });
        }
        log.push({
          did,
          operation: body,
          cid: operationCid(body),
          nullified: false,
          createdAt: "2026-12-01T00:01:00.000Z",
        });
        return new Response("", { status: 200 });
      }
      if (url.endsWith(`/${did}/log/audit`)) {
        return new Response(JSON.stringify(log), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    };

    await submitOperation("https://plc.test", did, genesis, strictDirectoryFetch);
    await expect(submitOperation("https://plc.test", did, genesis, strictDirectoryFetch)).resolves.toBeUndefined();

    await submitOperation("https://plc.test", did, update, strictDirectoryFetch);
    await expect(submitOperation("https://plc.test", did, update, strictDirectoryFetch)).resolves.toBeUndefined();
    await expect(submitOperation("https://plc.test", did, genesis, strictDirectoryFetch)).resolves.toBeUndefined();

    await expect(submitOperation("https://plc.test", did, conflicting, strictDirectoryFetch)).rejects.toThrow(
      /the directory refused the operation: 400/,
    );

    const forgedFetch: typeof fetch = async (_input, init) => {
      if (init?.method === "POST") return new Response("conflict", { status: 409 });
      const forged: AuditEntry[] = [
        {
          did,
          operation: { ...genesis, sig: update.sig },
          cid: operationCid(genesis),
          nullified: false,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ];
      return new Response(JSON.stringify(forged), { status: 200, headers: { "content-type": "application/json" } });
    };
    await expect(submitOperation("https://plc.test", did, genesis, forgedFetch)).rejects.toThrow(
      /the directory refused the operation: 409/,
    );
  });
});
