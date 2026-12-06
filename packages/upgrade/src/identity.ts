import type { HeldRecord } from "@pol/device";
import { createGenesis, type PlcOperation, randomRotationSecret, rotationKey, type Signer, secretKeySigner } from "@pol/zu";
import { FROM_TYPE } from "./records.ts";
import { identityOf } from "./v02.ts";

export interface OldIdentity {
  readonly id: string;
  readonly v?: number;
  readonly privateKey?: unknown;
  readonly sign?: { readonly privateKey?: unknown };
}

const enc = new TextEncoder();

export async function seedOf(key: unknown): Promise<Uint8Array> {
  if (key !== null && typeof key === "object" && "seed" in key && key.seed instanceof Uint8Array) return key.seed.slice();
  if (typeof CryptoKey !== "undefined" && key instanceof CryptoKey) {
    return new Uint8Array(await crypto.subtle.exportKey("pkcs8", key)).slice(-32);
  }
  throw new Error("not a V0.2 private key");
}

async function firstSigningSeed(secret: Uint8Array): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", secret.slice(), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("sibian-did-1"), info: enc.encode("sign/1") },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export async function keysOf(old: OldIdentity): Promise<{ statement: Signer; zuSeed: Uint8Array }> {
  if (old.v === 2) {
    const seed = await seedOf(old.sign?.privateKey);
    return { statement: secretKeySigner(seed), zuSeed: seed };
  }
  const s = await seedOf(old.privateKey);
  const statement = secretKeySigner(s);
  if (identityOf(`did:key:${statement.pub}`) !== old.id) throw new Error("the keyring's key is not this identity's");
  return { statement, zuSeed: await firstSigningSeed(s) };
}

export async function zuPubOf(old: OldIdentity): Promise<string> {
  return secretKeySigner((await keysOf(old)).zuSeed).pub;
}

export interface Continued {
  readonly did: string;
  readonly secret: Uint8Array;
  readonly rotation?: { readonly curve: "p256"; readonly secret: Uint8Array };
  readonly genesis?: PlcOperation;
}

export async function continueAs(old: OldIdentity, known: readonly HeldRecord[] = []): Promise<Continued> {
  const { zuSeed } = await keysOf(old);
  const pub = secretKeySigner(zuSeed).pub;
  const mine = known.filter((r) => r.header.type === FROM_TYPE && r.header.key === old.id && r.header.pub === pub);
  const earliest = mine.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.compare(b.cid))[0];
  if (earliest) return { did: earliest.header.by, secret: zuSeed };
  const rotationSecret = randomRotationSecret("p256");
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotationSecret), zuKeys: [pub] });
  return { did, secret: zuSeed, rotation: { curve: "p256", secret: rotationSecret }, genesis: op };
}
