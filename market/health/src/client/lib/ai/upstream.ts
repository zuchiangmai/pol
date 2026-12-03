import { sha256, sha384 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { getCollateralAndVerify } from "@phala/dcap-qvl";
import { computeSessionId } from "aci-verifier";
import { rtmr3 } from "./custody.ts";
import { verifyGpu } from "./nras.ts";
import { type Check, PHALA } from "./trust.ts";
import { chainHolds, parseCert, pemCerts } from "./x509.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A session record as `/v1/aci/sessions/{id}` serves it (the fields read here). */
export interface SessionRecord {
  session_id?: string;
  endpoint?: string;
  established_at?: number;
  expires_at?: number;
  verifier_id?: string;
  channel_binding?: { spki_sha256?: string }[];
  evidence?: { data?: string; digest?: string };
}

interface NodeEvidence {
  intel_quote: string;
  signing_address: string;
  tls_cert_fingerprint: string;
  request_nonce: string;
  event_log: string;
  nvidia_payload: string;
  info: { app_id?: string; app_cert?: string; tcb_info?: string | { app_compose?: string } };
}

const RTMR3_AT = 520;
const strip = (h: string) => h.replace(/^0x/i, "").toLowerCase();
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function replay(events: { imr: number; digest: string }[]): Uint8Array {
  let mr: Uint8Array = new Uint8Array(48);
  for (const e of events) {
    if (e.imr !== 3) continue;
    const d = hexToBytes(strip(e.digest));
    const padded = new Uint8Array(Math.max(48, d.length));
    padded.set(d);
    mr = sha384(concatBytes(mr, padded));
  }
  return mr;
}

function dataUrlBytes(data: string): Uint8Array {
  const b64 = data.slice(data.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * Verifies a phala model node independently of the gateway's claims: the record hashes to its id (up-0), the node's
 * TDX quote verifies and is not a debug TD (up-1), binds its signing address, TLS key and nonce (up-2), the gateway
 * pinned that TLS key (up-3), the code measured into RTMR3 is on the list (up-4), its keys come from an allowed KMS
 * with a certificate chain bound to its app id (up-k1, up-k2), and its GPUs pass NVIDIA's attestation (up-5).
 */
export async function verifyUpstream(
  record: SessionRecord,
  sessionId: string,
  fetchImpl: Fetch = fetch,
  now = Date.now(),
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (id: string, ok: boolean, detail?: string) => out.push({ id, status: ok ? "pass" : "fail", ...(detail ? { detail } : {}) });
  try {
    add("up-0", (await computeSessionId(record)) === sessionId, sessionId.slice(0, 16));
    add("up-0", record.verifier_id === PHALA.upstreamVerifier, record.verifier_id ?? "no verifier");
    const live = (record.expires_at ?? 0) * 1000 > now;
    add("up-0", live, "session not expired");
    const raw = dataUrlBytes(record.evidence?.data ?? "");
    add("up-0", `sha256:${bytesToHex(sha256(raw))}` === record.evidence?.digest, "evidence digest");
    const ev = JSON.parse(new TextDecoder().decode(raw)) as NodeEvidence & { all_attestations?: NodeEvidence[] };
    const many = ev.all_attestations;
    if (many && many.length !== 1) {
      add("up-0", false, `${many.length} nodes in one session`);
      return out;
    }
    const att = many?.[0] ?? ev;

    const quote = hexToBytes(strip(att.intel_quote));
    let td: { reportData: Uint8Array; tdAttributes: Uint8Array } | null = null;
    try {
      const v = await getCollateralAndVerify(quote);
      td = v.report.asTd10();
      const debug = td ? ((td.tdAttributes[0] ?? 1) & 1) === 1 : true;
      add("up-1", !!td && !debug, `TCB ${v.status}`);
    } catch (e) {
      add("up-1", false, msg(e));
    }
    if (!td) return out;

    const bound = concatBytes(
      sha256(concatBytes(hexToBytes(strip(att.signing_address)), hexToBytes(strip(att.tls_cert_fingerprint)))),
      hexToBytes(strip(att.request_nonce)),
    );
    add("up-2", same(td.reportData, bound), att.signing_address);

    const pinned = (record.channel_binding ?? []).map((c) => strip(c.spki_sha256 ?? ""));
    add("up-3", pinned.includes(strip(att.tls_cert_fingerprint)), record.endpoint);

    const events = JSON.parse(att.event_log) as { imr: number; digest: string; event: string; event_payload: string }[];
    const tcb = typeof att.info.tcb_info === "string" ? (JSON.parse(att.info.tcb_info) as { app_compose?: string }) : att.info.tcb_info;
    const compose = bytesToHex(sha256(new TextEncoder().encode(tcb?.app_compose ?? "")));
    const ev3 = rtmr3(att.event_log);
    const measured = ev3("compose-hash");
    const replayOk = same(replay(events), quote.subarray(RTMR3_AT, RTMR3_AT + 48));
    const listed = PHALA.upstreamCompose.some((h) => h === compose);
    add(
      "up-4",
      replayOk && measured.length === 1 && measured[0] === compose && listed,
      `compose-hash ${compose}${listed ? "" : " (not on the list)"}`,
    );
    if (!replayOk) return out;

    const appIds = ev3("app-id");
    const providers = ev3("key-provider").map((p) => JSON.parse(new TextDecoder().decode(hexToBytes(p))) as { name?: string; id?: string });
    const kmsCa = strip(providers[0]?.id ?? "");
    add("up-k1", providers.length === 1 && providers[0]?.name === "kms" && PHALA.upstreamKmsCa.some((k) => k === kmsCa), kmsCa.slice(-16));
    try {
      const appId = appIds.length === 1 ? strip(appIds[0] ?? "") : "";
      const certs = pemCerts(att.info.app_cert ?? "").map(parseCert);
      const root = certs.at(-1);
      const chain = await chainHolds(certs, now);
      const rootOk = !!root && root.subject === root.issuer && bytesToHex(root.spki) === kmsCa;
      const appCa = certs.find((c) => new TextDecoder().decode(c.ext("1.3.6.1.4.1.62397.1.4") ?? new Uint8Array()) === "app:ca");
      const caAppId = appCa ? bytesToHex(appCa.ext("1.3.6.1.4.1.62397.1.3") ?? new Uint8Array()) : "";
      add("up-k2", chain && rootOk && !!appId && caAppId === appId && appId === strip(att.info.app_id ?? ""), `app-id ${appId}`);
    } catch (e) {
      add("up-k2", false, msg(e));
    }
    out.push({
      id: "up-k3",
      status: "info",
      detail: "Phala KMS is centrally run: which node code may get keys is decided by Phala, with no on-chain record",
    });

    out.push(...(await verifyGpu(att.nvidia_payload, att.request_nonce, fetchImpl, now)));
  } catch (e) {
    add("up-0", false, msg(e));
  }
  return out;
}
