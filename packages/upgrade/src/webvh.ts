// A person's did:webvh in V0.2: which keys V0.2 counts as theirs once they
// moved off their inception key. Ported from sibian-os src/lib/webvh.js
// (`verifyLog`, did:webvh v1.0 resolution) and src/lib/didwebvh.js (`bound`,
// `canonicalOf`, `relKeys`, `keysOf`), which server/did.py mirrors: a key is a
// person's when it is in the current assertionMethod of their canonical log.
//
// The log is checked as V0.2 checks it, step by step: the SCID, each entry's
// hash chained to the one before, each entry's Data Integrity proof by a key
// the entry is authorised to be signed with (pre-rotation: the key's hash was
// promised by the entry before), versionTime strictly increasing, and the
// witnesses' proofs where the log names witnesses. A log that does not hold
// to its last entry counts only up to the last entry that does (the spec's
// Read, steps 10 and 11), as in V0.2. Nothing is taken on trust because it
// is in a file: the evidence is V0.2's own id/did records (the log and its
// witness proofs, signed by the person) and the witness files V0.2's server
// kept in KEEP/did/.

import { base58Decode, base58Encode, concat, sha256, utf8, verify } from "@pol/zu";
import { identityOf, isId, jcs } from "./v02.ts";

export const METHOD = "did:webvh:1.0";
/** How far in the future an entry's time may be (V0.2's FUTURE: five minutes). */
export const FUTURE = 5 * 60_000;
const MAX_PROOFS = 16;
const PARAMS = new Set(["method", "scid", "updateKeys", "nextKeyHashes", "witness", "watchers", "portable", "deactivated", "ttl"]);
const SCID = /^[1-9A-HJ-NP-Za-km-z]{46}$/;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|\+00:00)$/;
const VM = /^did:key:(z[1-9A-HJ-NP-Za-km-z]+)#(z[1-9A-HJ-NP-Za-km-z]+)$/;
/** A log is at most this many entries (server/did.py take_did). */
export const LOG_MAX = 200;

/** A log entry that does not hold; `detail` says which and why (for the operator, not the page). */
export class WebvhError extends Error {}
const invalid = (detail: string): WebvhError => new WebvhError(detail);

type Json = Record<string, unknown>;
const isMap = (x: unknown): x is Json => x !== null && typeof x === "object" && !Array.isArray(x);

/** base58btc(multihash(sha2-256(bytes))), without the multibase "z" (did:webvh's hashes). */
const mh = (bytes: Uint8Array): string => base58Encode(concat(Uint8Array.of(0x12, 0x20), sha256(bytes)));
export const hashJcs = (value: unknown): string => mh(utf8(jcs(value)));
/** The pre-rotation hash of a multikey (spec: Pre-Rotation Key Hash Generation). */
export const keyHash = (multikey: string): string => mh(utf8(multikey));

/** The 32 bytes of an Ed25519 multikey; throws on anything else. */
export function multikeyBytes(mk: unknown): Uint8Array {
  if (typeof mk !== "string" || !mk.startsWith("z")) throw invalid("multikey is not base58btc");
  let b: Uint8Array;
  try {
    b = base58Decode(mk.slice(1));
  } catch {
    throw invalid("multikey is not base58btc");
  }
  if (b.length !== 34 || b[0] !== 0xed || b[1] !== 0x01) throw invalid("multikey is not an Ed25519 public key");
  return b.subarray(2);
}
const isMultikey = (mk: unknown): mk is string => {
  try {
    multikeyBytes(mk);
    return true;
  } catch {
    return false;
  }
};

/** The parts of a did:webvh DID (V0.2's parseDid with `local`); throws when it is not one. */
export function parseDid(did: unknown): { scid: string; host: string; port: number | null; path: string[] } {
  const m = /^did:webvh:([^/?#]*)$/.exec(String(did));
  if (!m) throw invalid("not a did:webvh DID");
  const parts = (m[1] as string).split(":");
  if (parts.length < 2) throw invalid("no domain");
  const [scid, dom, ...segs] = parts as [string, string, ...string[]];
  if (!SCID.test(scid)) throw invalid("the SCID is not well formed");
  if (!/^[A-Za-z0-9\-.%]+$/.test(dom)) throw invalid("the domain has a character it may not");
  let name = dom;
  let port: number | null = null;
  const pm = /%3[Aa](\d{1,5})$/.exec(dom);
  if (pm) {
    name = dom.slice(0, pm.index);
    port = Number(pm[1]);
    if (!(port >= 1 && port <= 65535)) throw invalid("the port is out of range");
  }
  if (/%3[Aa]/.test(name)) throw invalid("the domain may not hold a colon");
  const decode = (s: string): string => {
    try {
      return decodeURIComponent(s);
    } catch {
      throw invalid("bad percent-encoding");
    }
  };
  let host: string;
  try {
    host = new URL(`https://${decode(name).normalize("NFC")}/`).hostname;
  } catch {
    throw invalid("the domain is not valid");
  }
  if (host.startsWith("[") || IPV4.test(host)) throw invalid("the domain may not be an IP address");
  const labels = host.split(".");
  if (labels.length < 2 || host.length > 253 || !labels.every((l) => LABEL.test(l))) throw invalid("not a fully qualified domain");
  const path = segs.map((s) => {
    if (!s) throw invalid("an empty path segment");
    const d = decode(s);
    if (d === "." || d === ".." || /[/\\\0]/.test(d) || d !== d.trim()) throw invalid("a bad path segment");
    return d;
  });
  return { scid, host, port, path };
}

/** The bytes a Data Integrity proof signs (V0.2's vp.js `signing`): the configuration (with the document's @context), then the document. */
function signing(doc: Json, config: Json): Uint8Array {
  const withContext = doc["@context"] === undefined ? config : { ...config, "@context": doc["@context"] };
  return concat(sha256(utf8(jcs(withContext))), sha256(utf8(jcs(doc))));
}

/** Checks a proof on `doc` by a did:key; the multikey that signed it, or throws (V0.2's `proven`). */
function proven(doc: Json, proof: unknown): string {
  if (!isMap(proof)) throw invalid("no proof");
  const { proofValue, ...config } = proof;
  if (config.type !== "DataIntegrityProof" || config.cryptosuite !== "eddsa-jcs-2022" || config.proofPurpose !== "assertionMethod")
    throw invalid("the proof's type, suite or purpose is wrong");
  const m = VM.exec(String(config.verificationMethod ?? ""));
  if (!m || m[1] !== m[2]) throw invalid("the proof's verificationMethod is wrong");
  if (typeof proofValue !== "string" || !proofValue.startsWith("z")) throw invalid("the proofValue is wrong");
  let sig: Uint8Array;
  try {
    sig = base58Decode(proofValue.slice(1));
  } catch {
    throw invalid("the proofValue is wrong");
  }
  if (!verify(multikeyBytes(m[1]), signing(doc, config), sig)) throw invalid("the signature does not match");
  return m[1] as string;
}

interface Witness {
  readonly threshold?: number;
  readonly witnesses?: readonly { readonly id?: unknown }[];
}
interface Params {
  method?: string;
  scid?: string;
  updateKeys: string[];
  nextKeyHashes: string[];
  witness: Witness;
  watchers: string[];
  portable: boolean;
  deactivated: boolean;
  ttl: number;
}
const DEFAULTS = (): Params => ({
  updateKeys: [],
  nextKeyHashes: [],
  witness: {},
  watchers: [],
  portable: false,
  deactivated: false,
  ttl: 3600,
});

function checkWitness(w: unknown): void {
  if (!isMap(w)) throw invalid("witness is wrong");
  if (Object.keys(w).length === 0) return;
  const list = w.witnesses;
  if (!Array.isArray(list) || list.length === 0) throw invalid("witnesses may not be empty");
  const ids = list.map((x) => (isMap(x) ? String(x.id ?? "").normalize("NFC") : ""));
  if (ids.some((id) => !id.startsWith("did:key:") || !isMultikey(id.slice("did:key:".length))))
    throw invalid("a witness is not an Ed25519 did:key");
  if (new Set(ids).size !== ids.length) throw invalid("a witness is named twice");
  const t = w.threshold;
  if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > ids.length) throw invalid("the witness threshold is wrong");
}

function cleanParams(p: unknown, first: boolean): Partial<Params> {
  if (!isMap(p)) throw invalid("parameters is not an object");
  const out: Json = {};
  const defaults: Json = { ...DEFAULTS() };
  for (const [k, v] of Object.entries(p)) {
    if (!PARAMS.has(k)) throw invalid(`unknown parameter ${k}`);
    out[k] = v === null ? (k in defaults ? structuredClone(defaults[k]) : v) : v;
  }
  if (first) {
    if (out.method !== METHOD) throw invalid(`method is not ${METHOD}`);
    if (typeof out.scid !== "string") throw invalid("the first entry has no scid");
    if (!Array.isArray(out.updateKeys)) throw invalid("the first entry has no updateKeys");
  } else {
    if ("scid" in out) throw invalid("scid is only in the first entry");
    if ("method" in out && out.method !== METHOD) throw invalid("method is wrong");
    if (out.portable === true) throw invalid("portable may be set only in the first entry");
  }
  if ("updateKeys" in out && (!Array.isArray(out.updateKeys) || !out.updateKeys.every(isMultikey))) throw invalid("updateKeys is wrong");
  if ("nextKeyHashes" in out && (!Array.isArray(out.nextKeyHashes) || !out.nextKeyHashes.every((h) => typeof h === "string" && h !== "")))
    throw invalid("nextKeyHashes is wrong");
  if ("watchers" in out && (!Array.isArray(out.watchers) || !out.watchers.every((u) => typeof u === "string" && u !== "")))
    throw invalid("watchers is wrong");
  if ("portable" in out && typeof out.portable !== "boolean") throw invalid("portable is wrong");
  if ("deactivated" in out && typeof out.deactivated !== "boolean") throw invalid("deactivated is wrong");
  if ("ttl" in out && !(Number.isInteger(out.ttl) && (out.ttl as number) >= 0 && (out.ttl as number) <= 2 ** 31))
    throw invalid("ttl is wrong");
  if ("witness" in out) checkWitness(out.witness);
  return out as Partial<Params>;
}

const witnessIds = (w: Witness): string[] => (w.witnesses ? w.witnesses.map((x) => String(x.id).normalize("NFC")) : []);
const active = (w: Witness | undefined): w is Witness => !!w && Object.keys(w).length > 0;

function timeOf(s: unknown): number {
  if (typeof s !== "string" || !TIME.test(s)) throw invalid("versionTime is not UTC ISO 8601");
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw invalid("versionTime is not valid");
  return t;
}

/** One entry of a log, verified. */
export interface Version {
  readonly number: number;
  readonly versionId: string;
  readonly time: number;
  readonly state: Json;
  /** The parameters in force once this entry applies. */
  readonly params: Params;
  /** The key that signed the entry (its first proof). */
  readonly signer: string;
}

export interface Verified {
  readonly versions: Version[];
  /** Why the log stops holding where it does; undefined when every entry holds. */
  readonly bad: WebvhError | undefined;
  readonly scid: string;
}

/**
 * Verifies a log, entry by entry, as V0.2's `verifyLog` does; `witness` is the
 * did-witness.json content (a list of { versionId, proof }). Throws only when
 * there is no log at all; otherwise `versions` holds the entries that hold.
 */
export function verifyLog(log: unknown, witness: unknown, now: number = Date.now()): Verified {
  if (!Array.isArray(log) || log.length === 0) throw invalid("no log");
  const versions: Version[] = [];
  let params: Params | undefined;
  let prevId = "";
  let prevTime = Number.NEGATIVE_INFINITY;
  let scid = "";
  let deactivated = false;
  let bad: WebvhError | undefined;
  const needs: { index: number; witness: Witness }[] = [];
  try {
    for (const [i, entry] of log.entries()) {
      const n = i + 1;
      if (!isMap(entry)) throw invalid(`entry ${n} is not an object`);
      if (Object.keys(entry).some((k) => !["versionId", "versionTime", "parameters", "state", "proof"].includes(k)))
        throw invalid(`entry ${n} has a field it may not`);
      if (deactivated) throw invalid(`entry ${n}: the DID was deactivated`);
      const first = i === 0;
      const p = cleanParams(entry.parameters, first);
      const prev: Params = params ?? { ...DEFAULTS(), method: METHOD };
      const next: Params = { ...prev, ...p };
      // Which keys may sign this entry (spec: Authorized Keys).
      let authorized: readonly string[];
      const pre = !first && prev.nextKeyHashes.length > 0;
      if (first) authorized = p.updateKeys ?? [];
      else if (pre) {
        if (!("updateKeys" in p)) throw invalid(`entry ${n}: pre-rotation is on, so updateKeys must be given`);
        if (!("nextKeyHashes" in p)) throw invalid(`entry ${n}: pre-rotation is on, so new nextKeyHashes must be given`);
        for (const k of p.updateKeys ?? [])
          if (!prev.nextKeyHashes.includes(keyHash(k))) throw invalid(`entry ${n}: an update key that was not promised`);
        authorized = p.updateKeys ?? [];
      } else authorized = prev.updateKeys;
      const proofs = Array.isArray(entry.proof) ? entry.proof : [];
      if (proofs.length === 0) throw invalid(`entry ${n} has no proof`);
      if (proofs.length > MAX_PROOFS) throw invalid(`entry ${n} has too many proofs`);
      const { proof: _, ...body } = entry;
      let signer = "";
      for (const proof of proofs) {
        const mk = proven(body, proof);
        if (!authorized.includes(mk)) throw invalid(`entry ${n} is signed by a key that is not an authorised update key`);
        signer ||= mk;
      }
      const vm = /^(\d+)-([1-9A-HJ-NP-Za-km-z]+)$/.exec(String(entry.versionId ?? ""));
      if (!vm || Number(vm[1]) !== n || String(n) !== vm[1]) throw invalid(`entry ${n}: the version number is wrong`);
      const time = timeOf(entry.versionTime);
      if (!(time > prevTime)) throw invalid(`entry ${n} is not later than the one before`);
      if (time > now + FUTURE) throw invalid(`entry ${n} is in the future`);
      if (first) {
        scid = p.scid as string;
        if (!SCID.test(scid)) throw invalid("the scid is not well formed");
        const text = JSON.stringify({ ...body, versionId: "{SCID}" })
          .split(scid)
          .join("{SCID}");
        if (hashJcs(JSON.parse(text)) !== scid) throw invalid("the SCID does not match");
        prevId = scid;
      }
      if (hashJcs({ ...body, versionId: prevId }) !== vm[2]) throw invalid(`entry ${n}: the entry hash does not match`);
      const state = entry.state;
      if (!isMap(state)) throw invalid(`entry ${n}: the state is wrong`);
      const sid = parseDid(String(state.id ?? ""));
      if (sid.scid !== scid) throw invalid(`entry ${n}: state.id does not carry the SCID`);
      if (!first) {
        const was = (versions.at(-1) as Version).state.id;
        if (state.id !== was) {
          if (!next.portable) throw invalid(`entry ${n}: a DID that is not portable changed its id`);
          if (!Array.isArray(state.alsoKnownAs) || !state.alsoKnownAs.includes(was))
            throw invalid(`entry ${n}: a moved DID must name the old one in alsoKnownAs`);
        }
      }
      // Witnesses (spec: DID Witnesses): which list must witness this entry.
      let need = prev.witness;
      if (first) need = next.witness;
      else if ("witness" in p && !active(prev.witness)) need = next.witness;
      if (active(need)) needs.push({ index: i, witness: need });
      if (next.deactivated) deactivated = true;
      versions.push({ number: n, versionId: String(entry.versionId), time, state, params: next, signer });
      params = next;
      prevId = String(entry.versionId);
      prevTime = time;
    }
  } catch (err) {
    if (!(err instanceof WebvhError)) throw err;
    bad = err;
  }
  if (needs.length > 0) {
    const ids = new Map(versions.map((v, i) => [v.versionId, i]));
    const signed = new Map<string, number>(); // witness → the last entry it signed
    for (const item of Array.isArray(witness) ? witness : []) {
      if (!isMap(item)) continue;
      const at = ids.get(item.versionId as string);
      if (at === undefined) continue;
      for (const proof of Array.isArray(item.proof) ? item.proof : []) {
        let mk: string;
        try {
          mk = proven({ versionId: item.versionId }, proof);
        } catch {
          continue;
        }
        const id = `did:key:${mk}`;
        if ((signed.get(id) ?? -1) < at) signed.set(id, at);
      }
    }
    for (const { index, witness: w } of needs) {
      if (index >= versions.length) break;
      const count = witnessIds(w).filter((id) => (signed.get(id) ?? -1) >= index).length;
      if (count < (w.threshold ?? 1)) {
        versions.length = index;
        bad ??= invalid(`entry ${index + 1} is not witnessed enough`);
        break;
      }
    }
  }
  return { versions, bad, scid };
}

/** The public keys (multikeys) a DID document lists under a relationship (V0.2's `relKeys`); Multikey only. */
export function relKeys(state: unknown, rel = "assertionMethod"): Set<string> {
  const out = new Set<string>();
  if (!isMap(state)) return out;
  const vms = Array.isArray(state.verificationMethod) ? state.verificationMethod : [];
  const full = (id: unknown): unknown => (typeof id === "string" && id.startsWith("#") ? `${String(state.id)}${id}` : id);
  const refs: readonly unknown[] = Array.isArray(state[rel]) ? state[rel] : [];
  for (const ref of refs) {
    const vm = typeof ref === "string" ? vms.find((v) => isMap(v) && full(v.id) === full(ref)) : ref;
    if (isMap(vm) && vm.type === "Multikey" && typeof vm.publicKeyMultibase === "string") out.add(vm.publicKeyMultibase);
  }
  return out;
}

/** The keys counted now: the last version's; none once deactivated (V0.2's `keysOf`). */
export function keysOf(versions: readonly Version[], rel = "assertionMethod"): Set<string> {
  const last = versions.at(-1);
  return !last || last.params.deactivated ? new Set() : relKeys(last.state, rel);
}

/**
 * Whether a log is this identity's (V0.2's `bound`): its first entry is signed
 * by the inception key, which is its one update key, and the DID's path is
 * u/<the identity number's first 16 digits>. The inception key is the one the
 * identity number comes from, so it is found from the number alone.
 */
export function bound(versions: readonly Version[], oldId: string): boolean {
  const first = versions[0];
  if (!first || !isId(oldId)) return false;
  const mk0 = first.params.updateKeys[0];
  if (first.params.updateKeys.length !== 1 || first.signer !== mk0 || identityOf(`did:key:${mk0}`) !== oldId) return false;
  try {
    const p = parseDid(first.state.id).path;
    return p.length === 2 && p[0] === "u" && p[1] === oldId.slice(0, 16);
  } catch {
    return false;
  }
}

/** When pre-rotation was armed: the first version that promises a next key; Infinity when never. */
const armedAt = (versions: readonly Version[]): number => versions.find((v) => v.params.nextKeyHashes.length > 0)?.time ?? Infinity;

/** A log V0.2 kept for a person, with whatever witness proofs it kept for it. */
export interface Candidate {
  readonly log: unknown;
  readonly witness?: unknown;
  /**
   * The did:key that signed the id/did record carrying it; none for a log
   * V0.2's server stored by itself. Such a log counts only when this is the
   * inception key or a key some verified version of the log lists
   * (server/did.py take_did).
   */
  readonly signedBy?: string;
}

export interface Canonical {
  readonly did: string;
  readonly scid: string;
  readonly versions: Version[];
  readonly at: number;
}

/**
 * Why a person's did:webvh does not give their key, as a code a page can show
 * (README.md「升级的回答」):
 *   no-did-log        V0.2's data holds no did:webvh log for this identity
 *   did-log-invalid   it holds logs, but none verifies, is the identity's and armed pre-rotation
 *   did-log-forked    two different armed logs: V0.2 kept the first that came, which is not known here
 *   did-deactivated   the person deactivated their DID
 *   key-not-current   the key is not in the DID's current assertionMethod (replaced, or never there)
 */
export type DidRefusal = "no-did-log" | "did-log-invalid" | "did-log-forked" | "did-deactivated" | "key-not-current";

/**
 * The canonical log among the candidates (V0.2's `canonicalOf`): each verified
 * with its witness proofs, only the versions that hold; it must be the
 * identity's and have armed pre-rotation. Among several: the earliest armed,
 * then the smallest SCID; of the same DID, the one with more versions.
 * Two armed logs with different SCIDs are refused: V0.2 pinned whichever
 * reached it first, which its data does not record.
 */
export function canonicalOf(candidates: readonly Candidate[], oldId: string, now: number = Date.now()): Canonical | DidRefusal {
  if (candidates.length === 0) return "no-did-log";
  let best: Canonical | undefined;
  const scids = new Set<string>();
  for (const c of candidates) {
    let res: Verified;
    try {
      res = verifyLog(c.log, c.witness, now);
    } catch {
      continue;
    }
    const vs = res.versions;
    if (!bound(vs, oldId)) continue;
    if (c.signedBy !== undefined && identityOf(c.signedBy) !== oldId) {
      const mk = c.signedBy.startsWith("did:key:") ? c.signedBy.slice("did:key:".length) : "";
      if (!vs.some((v) => relKeys(v.state).has(mk))) continue;
    }
    const at = armedAt(vs);
    if (at === Infinity) continue;
    scids.add(res.scid);
    const cand: Canonical = { did: String((vs.at(-1) as Version).state.id), scid: res.scid, versions: vs, at };
    if (!best || at < best.at || (at === best.at && res.scid < best.scid)) best = cand;
    else if (
      res.scid === best.scid &&
      (vs.length > best.versions.length ||
        (vs.length === best.versions.length && (vs.at(-1) as Version).versionId < (best.versions.at(-1) as Version).versionId))
    )
      best = cand;
  }
  if (!best) return "did-log-invalid";
  if (scids.size > 1) return "did-log-forked";
  return best;
}

/** Whether `key` (a did:key) is the identity's now, by its canonical did:webvh; the DID when so, else why not. */
export function didKey(
  candidates: readonly Candidate[],
  oldId: string,
  key: string,
  now: number = Date.now(),
): { did: string } | DidRefusal {
  const canon = canonicalOf(candidates, oldId, now);
  if (typeof canon === "string") return canon;
  if ((canon.versions.at(-1) as Version).params.deactivated) return "did-deactivated";
  if (!key.startsWith("did:key:") || !keysOf(canon.versions).has(key.slice("did:key:".length))) return "key-not-current";
  return { did: canon.did };
}

/**
 * Merges witness proof lists: each item kept as given (verifyLog checks every
 * proof and passes over those that do not hold), the same proof once.
 */
export function mergeWitness(...lists: unknown[]): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      const k = jcs(item);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
  }
  return out;
}
