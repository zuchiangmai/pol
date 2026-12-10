import { sha256, sha384 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { getCollateralAndVerify } from "@phala/dcap-qvl";
import { computeSessionId } from "aci-verifier";
import { ethCall, Unreachable } from "./chain.ts";
import { verifyGpu } from "./nras.ts";
import { type Check, PHALA } from "./trust.ts";
import { chainHolds, parseCert, pemCerts } from "./x509.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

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
export const CHAIN_DOWN = "Ethereum RPC unreachable";
const strip = (h: string) => h.replace(/^0x/i, "").toLowerCase();
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const RUNTIME_EVENT = 0x08000001;
const HEX = /^(?:[0-9a-f]{2})*$/;

interface Measured {
  ok: boolean;
  why: string;
  payloads: (name: string) => string[];
}

export function measure(eventLog: string, rtmr3: Uint8Array): Measured {
  const kept: { event: string; payload: string }[] = [];
  const payloads = (name: string) => kept.filter((e) => e.event === name).map((e) => e.payload);
  const refuse = (why: string): Measured => ({ ok: false, why, payloads: () => [] });
  const parsed: unknown = JSON.parse(eventLog);
  if (!Array.isArray(parsed)) return refuse("the event log is not a list");
  let mr: Uint8Array = new Uint8Array(48);
  for (const [i, e] of parsed.entries()) {
    if (!e || typeof e !== "object" || !("imr" in e) || e.imr !== 3) continue;
    const type = "event_type" in e ? e.event_type : undefined;
    const event = "event" in e ? e.event : undefined;
    const payload = "event_payload" in e && typeof e.event_payload === "string" ? e.event_payload.toLowerCase() : undefined;
    const digest = "digest" in e && typeof e.digest === "string" ? strip(e.digest) : undefined;
    if ("version" in e && e.version !== 1) return refuse(`event ${i} has an unsupported version`);
    if (type !== RUNTIME_EVENT || typeof event !== "string" || event.includes(":")) return refuse(`event ${i} is not a runtime event`);
    if (payload === undefined || !HEX.test(payload) || digest === undefined) return refuse(`event ${i} is malformed`);
    const head = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, RUNTIME_EVENT, true);
    const sep = Uint8Array.of(0x3a);
    const computed = sha384(concatBytes(head, sep, new TextEncoder().encode(event), sep, hexToBytes(payload)));
    if (bytesToHex(computed) !== digest) return refuse(`event ${i} (${event}) does not match its digest`);
    mr = sha384(concatBytes(mr, computed));
    kept.push({ event, payload });
  }
  if (!same(mr, rtmr3)) return refuse("the event log does not replay to RTMR3");
  return { ok: true, why: "", payloads };
}

export async function allowedOnChain(appIds: readonly string[], compose: string, fetchImpl: Fetch = fetch): Promise<Check[]> {
  const app = `0x${strip(appIds.length === 1 ? (appIds[0] ?? "") : "")}`;
  if (!PHALA.upstreamApps.some((a) => a === app)) {
    return [{ id: "up-c0", status: "fail", detail: `app-id ${appIds.join(", ") || "missing"} is not a pinned Phala node app` }];
  }
  const pinnedApp: Check = { id: "up-c0", status: "pass", detail: app };
  try {
    const [allowed, ownerWord] = await Promise.all([
      ethCall(PHALA.upstreamRpcs, app, "allowedComposeHashes(bytes32)", strip(compose), fetchImpl),
      ethCall(PHALA.upstreamRpcs, app, "owner()", "", fetchImpl),
    ]);
    const owner = `0x${ownerWord.slice(26)}`;
    if (allowed.length !== 66 || ownerWord.length !== 66) throw new Error(`no app contract at ${app}`);
    return [
      pinnedApp,
      { id: "up-c1", status: BigInt(allowed) === 1n ? "pass" : "fail", detail: `compose-hash ${compose} at ${app}` },
      { id: "up-c2", status: owner === PHALA.upstreamOwner ? "pass" : "fail", detail: owner },
    ];
  } catch (e) {
    const detail = e instanceof Unreachable ? `${CHAIN_DOWN}: ${e.message}` : msg(e);
    return [pinnedApp, { id: "up-c1", status: "fail", detail }, { id: "up-c2", status: "fail", detail }];
  }
}

function dataUrlBytes(data: string): Uint8Array {
  const b64 = data.slice(data.indexOf(",") + 1);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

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

    const tcb = typeof att.info.tcb_info === "string" ? (JSON.parse(att.info.tcb_info) as { app_compose?: string }) : att.info.tcb_info;
    const compose = bytesToHex(sha256(new TextEncoder().encode(tcb?.app_compose ?? "")));
    const log = measure(att.event_log, quote.subarray(RTMR3_AT, RTMR3_AT + 48));
    const ev3 = log.payloads;
    const measured = ev3("compose-hash");
    add("up-4", log.ok && measured.length === 1 && measured[0] === compose, log.ok ? `compose-hash ${compose}` : log.why);
    if (!log.ok) return out;

    const appIds = ev3("app-id");
    out.push(...(await allowedOnChain(appIds, compose, fetchImpl)));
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
    out.push(...(await verifyGpu(att.nvidia_payload, att.request_nonce, fetchImpl, now)));
  } catch (e) {
    add("up-0", false, msg(e));
  }
  return out;
}
