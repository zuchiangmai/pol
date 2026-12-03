import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { type Check, PHALA } from "./trust.ts";
import { chainHolds, parseCert, verifyRawEcdsa } from "./x509.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
type Claims = Record<string, unknown>;

const b64url = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json = (b: Uint8Array): Claims => JSON.parse(new TextDecoder().decode(b)) as Claims;

class Unavailable extends Error {}

async function jwks(fetchImpl: Fetch): Promise<{ kid?: string; x5c?: string[] }[]> {
  let r: Response;
  try {
    r = await fetchImpl(PHALA.nrasJwks);
  } catch (e) {
    throw new Unavailable(`JWKS: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!r.ok) throw new Unavailable(`JWKS HTTP ${r.status}`);
  const j = (await r.json()) as { keys?: { kid?: string; x5c?: string[] }[] };
  return j.keys ?? [];
}

async function verifyJwt(jwt: string, keys: readonly { kid?: string; x5c?: string[] }[], now: number): Promise<Claims> {
  const [h = "", p = "", s = ""] = jwt.split(".");
  const header = json(b64url(h));
  if (header.alg !== "ES384") throw new Error("not ES384");
  const jwk = keys.find((k) => k.kid === header.kid);
  const [leafB64, interB64] = jwk?.x5c ?? [];
  if (!leafB64 || !interB64) throw new Error(`no certificate for key ${String(header.kid)}`);
  const leaf = parseCert(Uint8Array.from(atob(leafB64), (c) => c.charCodeAt(0)));
  const inter = parseCert(Uint8Array.from(atob(interB64), (c) => c.charCodeAt(0)));
  const pinned = PHALA.nvidiaIntermediates.some((k) => k === bytesToHex(inter.spki));
  if (!pinned) throw new Error("NVIDIA signed with an intermediate this version does not know; update the app");
  if (leaf.issuer !== inter.subject || !(await chainHolds([leaf], now, inter.spki)))
    throw new Error("NVIDIA key certificate does not verify");
  const ok = await verifyRawEcdsa(leaf.spki, "SHA-384", b64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("JWT signature does not verify");
  const claims = json(b64url(p));
  if (claims.iss !== PHALA.nrasIssuer) throw new Error("JWT issuer");
  if (typeof claims.exp === "number" && claims.exp * 1000 < now) throw new Error("JWT expired");
  return claims;
}

/**
 * Judges NRAS's verified verdict for up-5: the platform token must pass for this nonce and list at least one GPU, and
 * every GPU it lists must have its own passing token whose digest the platform token carries.
 */
export function gpuVerdict(plat: Claims, gpus: Readonly<Record<string, { jwt: string; claims: Claims }>>, nonce: string): Check[] {
  const out: Check[] = [];
  const add = (ok: boolean, detail: string) => out.push({ id: "up-5", status: ok ? "pass" : "fail", detail });
  const submods = (plat.submods ?? {}) as Record<string, [string, [string, string]] | undefined>;
  const listed = Object.keys(submods);
  add(plat["x-nvidia-overall-att-result"] === true && plat.eat_nonce === nonce, `platform: ${listed.length} GPU`);
  add(listed.length > 0, "platform lists at least one GPU");
  for (const name of listed) if (!gpus[name]) add(false, `${name}: no GPU token`);
  for (const [name, { jwt, claims: g }] of Object.entries(gpus)) {
    const digest = submods[name]?.[1]?.[1] === bytesToHex(sha256(new TextEncoder().encode(jwt)));
    add(
      g.measres === "success" &&
        g.dbgstat === "disabled" &&
        g.secboot === true &&
        g["x-nvidia-gpu-attestation-report-nonce-match"] === true &&
        g.eat_nonce === nonce &&
        digest,
      `${name}: ${String(g.hwmodel)}`,
    );
  }
  return out;
}

/**
 * up-5: the node's NVIDIA GPU evidence, judged by NVIDIA NRAS through the backend's forwarding proxy. The proxy only
 * carries bytes; the JWTs are verified here, so it can't forge a verdict. When the proxy or NRAS can't be reached the
 * step is a skip, never a pass, and a failure already found stays a failure.
 */
export async function verifyGpu(nvidiaPayload: string, nonce: string, fetchImpl: Fetch = fetch, now = Date.now()): Promise<Check[]> {
  const out: Check[] = [];
  const add = (ok: boolean, detail: string) => out.push({ id: "up-5", status: ok ? "pass" : "fail", detail });
  try {
    const payload = JSON.parse(nvidiaPayload) as { nonce?: unknown };
    add(payload.nonce === nonce, "GPU evidence nonce == TDX request nonce");
    let r: Response;
    try {
      r = await fetchImpl(PHALA.nrasProxy, { method: "POST", headers: { "content-type": "application/json" }, body: nvidiaPayload });
    } catch (e) {
      throw new Unavailable(e instanceof Error ? e.message : String(e));
    }
    if (r.status === 502 || r.status === 429 || r.status === 503) throw new Unavailable(`proxy HTTP ${r.status}`);
    if (!r.ok) throw new Error(`NRAS HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const [[, platformJwt = ""] = [], gpuJwts = {}] = (await r.json()) as [[string, string], Record<string, string>];
    const keys = await jwks(fetchImpl);
    const plat = await verifyJwt(platformJwt, keys, now);
    const gpus: Record<string, { jwt: string; claims: Claims }> = {};
    for (const [name, jwt] of Object.entries(gpuJwts)) gpus[name] = { jwt, claims: await verifyJwt(jwt, keys, now) };
    out.push(...gpuVerdict(plat, gpus, nonce));
  } catch (e) {
    if (e instanceof Unavailable) return [...out, { id: "up-5", status: "skip", detail: `GPU verification unavailable: ${e.message}` }];
    add(false, e instanceof Error ? e.message : String(e));
  }
  return out;
}
