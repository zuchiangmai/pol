import { bytesToHex } from "@noble/hashes/utils.js";
import { AsnConvert } from "@peculiar/asn1-schema";
import { Certificate } from "@peculiar/asn1-x509";

interface Cert {
  der: Uint8Array;
  tbs: Uint8Array;
  sigAlg: string;
  sig: Uint8Array;
  spki: Uint8Array;
  subject: string;
  issuer: string;
  notBefore: number;
  notAfter: number;
  ext(oid: string): Uint8Array | undefined;
}

function tlv(b: Uint8Array, at: number): { start: number; end: number } {
  const first = b[at + 1] ?? 0;
  if (first < 0x80) return { start: at + 2, end: at + 2 + first };
  const n = first & 0x7f;
  let len = 0;
  for (let i = 0; i < n; i++) len = len * 256 + (b[at + 2 + i] ?? 0);
  return { start: at + 2 + n, end: at + 2 + n + len };
}

/** Parses one DER certificate; throws on anything that is not one. */
export function parseCert(der: Uint8Array): Cert {
  const c = AsnConvert.parse(der, Certificate);
  const outer = tlv(der, 0);
  const inner = tlv(der, outer.start);
  const t = c.tbsCertificate;
  const exts = t.extensions ?? [];
  return {
    der,
    tbs: der.slice(outer.start, inner.end),
    sigAlg: c.signatureAlgorithm.algorithm,
    sig: new Uint8Array(c.signatureValue),
    spki: new Uint8Array(AsnConvert.serialize(t.subjectPublicKeyInfo)),
    subject: bytesToHex(new Uint8Array(AsnConvert.serialize(t.subject))),
    issuer: bytesToHex(new Uint8Array(AsnConvert.serialize(t.issuer))),
    notBefore: t.validity.notBefore.getTime().getTime(),
    notAfter: t.validity.notAfter.getTime().getTime(),
    ext(oid) {
      const e = exts.find((x) => x.extnID === oid);
      if (!e) return undefined;
      const v = new Uint8Array(e.extnValue.buffer);
      if (v[0] !== 0x04) return v;
      const r = tlv(v, 0);
      return v.slice(r.start, r.end);
    },
  };
}

/** PEM blocks → DER certificates, in the order written. */
export function pemCerts(pem: string): Uint8Array[] {
  return [...pem.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g)].map((m) =>
    Uint8Array.from(atob((m[1] ?? "").replace(/\s+/g, "")), (ch) => ch.charCodeAt(0)),
  );
}

const ALGS: Record<string, { kind: "ec" | "rsa"; hash: string }> = {
  "1.2.840.10045.4.3.2": { kind: "ec", hash: "SHA-256" },
  "1.2.840.10045.4.3.3": { kind: "ec", hash: "SHA-384" },
  "1.2.840.113549.1.1.11": { kind: "rsa", hash: "SHA-256" },
  "1.2.840.113549.1.1.12": { kind: "rsa", hash: "SHA-384" },
};
const CURVES: Record<string, { name: string; size: number }> = {
  "2a8648ce3d030107": { name: "P-256", size: 32 },
  "2b81040022": { name: "P-384", size: 48 },
};

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer;

function curveOf(spki: Uint8Array): { name: string; size: number } {
  const hex = bytesToHex(spki);
  for (const [oid, c] of Object.entries(CURVES)) if (hex.includes(oid)) return c;
  throw new Error("unsupported curve");
}

function rawEcdsa(der: Uint8Array, size: number): Uint8Array {
  const seq = tlv(der, 0);
  const r = tlv(der, seq.start);
  const s = tlv(der, r.end);
  const pad = (x: Uint8Array) => {
    const t = x[0] === 0 ? x.subarray(1) : x;
    const out = new Uint8Array(size);
    out.set(t.subarray(Math.max(0, t.length - size)), size - Math.min(size, t.length));
    return out;
  };
  const out = new Uint8Array(size * 2);
  out.set(pad(der.subarray(r.start, r.end)), 0);
  out.set(pad(der.subarray(s.start, s.end)), size);
  return out;
}

async function verifyWith(spki: Uint8Array, sigAlg: string, sig: Uint8Array, data: Uint8Array): Promise<boolean> {
  const alg = ALGS[sigAlg];
  if (!alg) return false;
  if (alg.kind === "rsa") {
    const key = await crypto.subtle.importKey("spki", buf(spki), { name: "RSASSA-PKCS1-v1_5", hash: alg.hash }, false, ["verify"]);
    return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, buf(sig), buf(data));
  }
  const curve = curveOf(spki);
  const key = await crypto.subtle.importKey("spki", buf(spki), { name: "ECDSA", namedCurve: curve.name }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: alg.hash }, key, buf(rawEcdsa(sig, curve.size)), buf(data));
}

/** Verifies a raw (r‖s) ECDSA signature, as JWS ES384 carries it. */
export async function verifyRawEcdsa(spki: Uint8Array, hash: string, sig: Uint8Array, data: Uint8Array): Promise<boolean> {
  const curve = curveOf(spki);
  const key = await crypto.subtle.importKey("spki", buf(spki), { name: "ECDSA", namedCurve: curve.name }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash }, key, buf(sig), buf(data));
}

/** Whether each certificate is signed by the next (the last by itself, or by `anchor` when given) and valid at `now`. */
export async function chainHolds(certs: readonly Cert[], now: number, anchor?: Uint8Array): Promise<boolean> {
  if (!certs.length) return false;
  for (const [i, c] of certs.entries()) {
    if (now < c.notBefore || now > c.notAfter) return false;
    const next = certs[i + 1];
    const signer = next?.spki ?? anchor ?? c.spki;
    if (next && c.issuer !== next.subject) return false;
    if (!(await verifyWith(signer, c.sigAlg, c.sig, c.tbs))) return false;
  }
  return true;
}
