import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ethCall, Unreachable } from "./chain.ts";
import { type Check, PHALA } from "./trust.ts";

interface Event {
  imr: number;
  event: string;
  event_payload: string;
}
interface CustodyKey {
  role: string;
  purpose: string;
  public_key: string;
  kms_public_key: string;
  signature_chain: string[];
}

const strip = (h: string) => h.replace(/^0x/i, "").toLowerCase();

function recover(msg: Uint8Array, sigHex: string): string {
  const sig = hexToBytes(strip(sigHex));
  if (sig.length !== 65) throw new Error("signature is not 65 bytes");
  const rec = concatBytes(Uint8Array.of((sig[64] as number) % 27), sig.subarray(0, 64));
  return bytesToHex(secp256k1.recoverPublicKey(rec, keccak_256(msg), { prehash: false }));
}

const compressed = (pub: string) => secp256k1.Point.fromHex(strip(pub)).toHex(true);

/** The RTMR3 events of a replayed event log (id-4 must have passed, so the log matches the quote). */
export function rtmr3(eventLog: string): (name: string) => string[] {
  const events = JSON.parse(eventLog) as Event[];
  return (name) => events.filter((e) => e.imr === 3 && e.event === name).map((e) => e.event_payload);
}

/**
 * id-5: the gateway's keys come from the dstack KMS pinned in the code (5a provider, 5b signature chains, 5c keyset
 * membership), and the KMS on Base still authorizes this compose hash under the expected owner (5d, 5e).
 */
export async function custody(
  attestation: { evidence: { event_log: string; key_custody: { provider: string; keys: CustodyKey[] } }; workload_keyset: unknown },
  composeHash: string,
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (id: string, ok: boolean, detail?: string) => out.push({ id, status: ok ? "pass" : "fail", ...(detail ? { detail } : {}) });
  const ev = rtmr3(attestation.evidence.event_log);
  const appId = strip(ev("app-id")[0] ?? "");
  let provider: { name?: unknown; id?: unknown } = {};
  try {
    provider = JSON.parse(new TextDecoder().decode(hexToBytes(ev("key-provider")[0] ?? ""))) as typeof provider;
  } catch {
    provider = {};
  }
  add("id-5a", provider.name === "kms" && provider.id === PHALA.kmsCa && appId.length === 40, `app-id 0x${appId}`);

  const ks = attestation.workload_keyset as {
    receipt_signing_keys?: { public_key: string }[];
    e2ee_public_keys?: { public_key: string }[];
  };
  const listed = new Set([...(ks.receipt_signing_keys ?? []), ...(ks.e2ee_public_keys ?? [])].map((k) => strip(k.public_key)));
  const keys = attestation.evidence.key_custody.keys;
  for (const k of keys) {
    try {
      const [appSig = "", kmsSig = ""] = k.signature_chain;
      const appPub = recover(utf8ToBytes(`${k.purpose}:${k.kms_public_key}`), appSig);
      const root = recover(concatBytes(utf8ToBytes("dstack-kms-issued:"), hexToBytes(appId), hexToBytes(appPub)), kmsSig);
      add("id-5b", attestation.evidence.key_custody.provider === "dstack-kms" && root === PHALA.kmsK256, k.role);
    } catch (e) {
      add("id-5b", false, `${k.role}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const linked = k.role !== "e2ee-secp256k1" || compressed(k.public_key) === strip(k.kms_public_key);
    add("id-5c", listed.has(strip(k.public_key)) && linked, k.role);
  }
  add(
    "id-5c",
    keys.some((k) => k.role === "receipt"),
    "receipt",
  );

  try {
    const app = `0x${appId}`;
    const allowed = await ethCall(PHALA.rpcs, app, "allowedComposeHashes(bytes32)", strip(composeHash), fetchImpl);
    add("id-5d", BigInt(allowed) === 1n, composeHash);
    const owner = `0x${(await ethCall(PHALA.rpcs, app, "owner()", "", fetchImpl)).slice(26)}`;
    add("id-5e", owner === PHALA.appOwner, owner);
  } catch (e) {
    if (e instanceof Unreachable) out.push({ id: "id-5d", status: "skip", detail: `Base RPC unreachable: ${e.message}` });
    else add("id-5d", false, e instanceof Error ? e.message : String(e));
  }
  return out;
}
