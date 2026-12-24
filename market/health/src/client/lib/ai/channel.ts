import {
  type AttestationReport,
  computeKeysetDigest,
  createE2eeFetch,
  E2EE_V2_1_X25519,
  type ReportTranscript,
  reportTranscript,
  type WorkloadKeyset,
} from "aci-verifier";
import { custody } from "./custody.ts";
import type { Step } from "./protocol.ts";
import { type Check, PHALA, reviewed } from "./trust.ts";
import { CHAIN_DOWN, type SessionRecord, verifyUpstream } from "./upstream.ts";
import { msg, within } from "./wait.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class ChannelError extends Error {
  readonly code: "network" | "gateway" | "custody" | "upstream";
  readonly checks: Check[];
  constructor(code: ChannelError["code"], message: string, checks: Check[] = []) {
    super(message);
    this.name = "ChannelError";
    this.code = code;
    this.checks = checks;
  }
}

interface Pinned {
  id: string;
  endpoint: string;
  expiresAt: number;
  checks: Check[];
}

export interface Channel {
  at: number;
  model: string;
  notAfter: number;
  composeHash: string;
  reviewed: boolean;
  source: string;
  keyset: WorkloadKeyset;
  digest: string;
  gateway: Check[];
  pinned: Pinned[];
  transcript: ReportTranscript;
}

const MAX_NODES = 3;
const MIN_LEFT_MS = 5 * 60_000;
const LAST_LEFT_MS = 30_000;
const ESTABLISH_MS = 90_000;
const UNREACHED = /failed to fetch\b.*: 5\d\d\b|failed to fetch$|fetch failed|timed out|networkerror|load failed|network request failed/i;

function nonceHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function getJson(fetchImpl: Fetch, url: string): Promise<unknown> {
  let r: Response;
  try {
    r = await fetchImpl(url);
  } catch (e) {
    throw new ChannelError("network", `${msg(e)}${e instanceof Error && e.cause ? `: ${msg(e.cause)}` : ""}`);
  }
  if (!r.ok) throw new ChannelError("network", `HTTP ${r.status} from ${new URL(url).pathname}`);
  return r.json();
}

function custodyInput(report: AttestationReport): Parameters<typeof custody>[0] {
  const ev = report.attestation.evidence;
  if (!ev || typeof ev !== "object" || !("event_log" in ev) || !("key_custody" in ev))
    throw new ChannelError("custody", "no key custody evidence");
  const { event_log, key_custody } = ev;
  if (typeof event_log !== "string" || !key_custody || typeof key_custody !== "object")
    throw new ChannelError("custody", "malformed key custody evidence");
  return {
    evidence: { event_log, key_custody: key_custody as Parameters<typeof custody>[0]["evidence"]["key_custody"] },
    workload_keyset: report.attestation.workload_keyset,
  };
}

export function stageError(stage: "gateway" | "custody", checks: readonly Check[], line: string): ChannelError {
  const bad = checks.filter((c) => c.status === "fail" || c.status === "skip");
  const unreached = (c: Check) => c.status === "skip" || (c.id === "id-1" && UNREACHED.test(c.detail ?? ""));
  if (bad.length && bad.every(unreached))
    return new ChannelError("network", `could not be reached: ${bad.map((c) => c.detail ?? c.id).join("; ")}`, [...checks]);
  return new ChannelError(stage, line, [...checks]);
}

export async function nodesFor(
  model: string,
  fetchImpl: Fetch,
  now: () => number,
  tell: (cs: readonly Check[], node?: string) => void,
  verify: typeof verifyUpstream = verifyUpstream,
): Promise<{ pinned: Pinned[]; refused: Check[]; why: string }> {
  const list = (await getJson(fetchImpl, `${PHALA.root}/v1/aci/sessions?model=${encodeURIComponent(model)}`)) as {
    sessions?: SessionRecord[];
  };
  const all = list.sessions ?? [];
  const direct = all.filter((s) => s.verifier_id === PHALA.upstreamVerifier && typeof s.session_id === "string");
  const left = (s: SessionRecord) => (s.expires_at ?? 0) * 1000 - now();
  const live = direct.filter((s) => left(s) > MIN_LEFT_MS);
  const ending = direct.filter((s) => left(s) > LAST_LEFT_MS && left(s) <= MIN_LEFT_MS);
  const pinned: Pinned[] = [];
  const refused: Check[] = [];
  const unreachable: unknown[] = [];
  const failed: string[] = [];
  let chainDown = 0;
  const candidates: SessionRecord[] = [];
  const round = async (group: readonly SessionRecord[]) => {
    candidates.push(...group);
    const verified = await Promise.all(
      group.map(async (s) => {
        const id = s.session_id as string;
        let record: SessionRecord;
        try {
          record = (await getJson(fetchImpl, `${PHALA.root}/v1/aci/sessions/${id}`)) as SessionRecord;
        } catch (e) {
          unreachable.push(e);
          const checks: Check[] = [{ id: "up-0", status: "fail", detail: `session record: ${msg(e)}` }];
          tell(checks, id.slice(0, 12));
          return { id, record: s, checks };
        }
        const checks = await verify(record, id, fetchImpl, now());
        tell(checks, id.slice(0, 12));
        return { id, record, checks };
      }),
    );
    for (const { id, record, checks } of verified) {
      const bad = checks.filter((c) => c.status === "fail");
      const where = record.endpoint ?? id.slice(0, 12);
      if (bad.length) {
        refused.push(...bad.map((c) => ({ ...c, detail: `${model} ${where}: ${c.detail ?? ""}` })));
        failed.push(`${where} failed ${bad.map((c) => `${c.id}${c.detail ? ` (${c.detail})` : ""}`).join(", ")}`);
        if (bad.every((c) => (c.id === "up-c1" || c.id === "up-c2") && c.detail?.startsWith(CHAIN_DOWN))) chainDown++;
      } else pinned.push({ id, endpoint: record.endpoint ?? "", expiresAt: (record.expires_at ?? 0) * 1000, checks });
    }
  };
  await round(live.slice(0, MAX_NODES));
  if (!pinned.length) await round(ending.slice(0, MAX_NODES));
  if (candidates.length && unreachable.length === candidates.length) throw unreachable[0];
  if (!pinned.length && chainDown && unreachable.length + chainDown === candidates.length)
    throw new ChannelError("network", `${model}: ${CHAIN_DOWN}, so no model node could be checked`, refused);
  const others = [...new Set(all.filter((s) => s.verifier_id !== PHALA.upstreamVerifier).map((s) => s.verifier_id ?? "?"))];
  const why = [
    `${model}: ${all.length} session(s) listed`,
    others.length ? `${all.length - direct.length} by other verifiers (${others.join(", ")}), not ${PHALA.upstreamVerifier}` : "",
    ending.length ? `${ending.length} expiring within ${MIN_LEFT_MS / 60_000} min, used only if no other passes` : "",
    direct.length > live.length + ending.length
      ? `${direct.length - live.length - ending.length} expiring within ${LAST_LEFT_MS / 1000} s`
      : "",
    candidates.length ? `${pinned.length}/${candidates.length} verified` : "none to verify",
    ...failed,
  ]
    .filter(Boolean)
    .join("; ");
  return { pinned, refused, why };
}

export async function firstModel(
  models: readonly string[],
  nodes: (model: string) => ReturnType<typeof nodesFor>,
  step: (s: Step) => void,
): Promise<{ model: string; pinned: Pinned[] }> {
  let found: { model: string; pinned: Pinned[] } | null = null;
  const refused: Check[] = [];
  const whys: string[] = [];
  let unreached = 0;
  for (const model of models.map(servedModel)) {
    step({ id: "nodes", status: "run", detail: model });
    let got: Awaited<ReturnType<typeof nodesFor>>;
    try {
      got = await nodes(model);
    } catch (e) {
      if (!(e instanceof ChannelError) || e.code !== "network") throw e;
      unreached++;
      whys.push(`${model}: ${e.message}`);
      continue;
    }
    if (got.pinned.length) {
      found = { model, pinned: got.pinned };
      step({ id: "nodes", status: "pass", detail: `${model}: ${got.pinned.length} verified` });
      break;
    }
    refused.push(...got.refused);
    whys.push(got.why);
  }
  if (!found) {
    step({ id: "nodes", status: "fail", detail: whys.join(" | ") });
    if (unreached === models.length) throw new ChannelError("network", whys.join(" | "), refused);
    throw new ChannelError("upstream", `no model node passed verification. ${whys.join(" | ")}`, refused);
  }
  return found;
}

export const servedModel = (model: string): string => PHALA.servedBy.get(model) ?? model;

interface EstablishOptions {
  fetch?: Fetch;
  now?: () => number;
  models?: readonly string[];
  onStep?: (s: Step) => void;
}

export function establish(o: EstablishOptions = {}): Promise<Channel> {
  return within(
    verified(o),
    ESTABLISH_MS,
    () => new ChannelError("network", `the AI service was not verified within ${ESTABLISH_MS / 1000} s`),
  );
}

async function verified(o: EstablishOptions): Promise<Channel> {
  const fetchImpl: Fetch = o.fetch ?? ((u, i) => fetch(u, i));
  const step = o.onStep ?? (() => {});
  const tell = (cs: readonly Check[], node?: string) => {
    for (const c of cs) step({ ...c, ...(node ? { node } : {}) });
  };
  const now = o.now ?? Date.now;
  const models = o.models ?? PHALA.models;
  const nonce = nonceHex();
  step({ id: "attest", status: "run", detail: `nonce ${nonce.slice(0, 16)}…` });
  const report = (await getJson(fetchImpl, `${PHALA.root}/v1/aci/attestation?nonce=${nonce}`)) as AttestationReport;

  const first = await reportTranscript(report, nonce, { online: true, now: Math.floor(now() / 1000) });
  const gw = (ids: string[]) =>
    first.lines
      .filter((l) => ids.includes(l.id))
      .map(
        (l): Check => ({
          id: l.id,
          status: l.status === "pass" ? "pass" : l.status === "skip" ? "skip" : "fail",
          ...(l.detail ? { detail: l.detail } : {}),
        }),
      );
  const base = gw(["id-1", "id-2", "id-3", "id-4"]);
  tell(base);
  const composeHash = first.composeHash;
  if (!composeHash || base.length !== 4 || base.some((c) => c.status !== "pass")) {
    throw stageError("gateway", base, first.verdict.line);
  }
  step({ id: "attest", status: "pass", detail: `compose ${composeHash.slice(0, 16)}…` });

  step({ id: "custody", status: "run", detail: "Ethereum mainnet" });
  const held = await custody(custodyInput(report), composeHash, fetchImpl);
  tell(held);
  step({ id: "custody", status: held.every((c) => c.status === "pass") ? "pass" : "fail" });
  if (held.some((c) => c.status !== "pass"))
    throw stageError("custody", [...base, ...held], "the gateway's key custody or authorization did not verify");

  const bound = await reportTranscript(report, nonce, {
    online: true,
    now: Math.floor(now() / 1000),
    channel: { e2ee: E2EE_V2_1_X25519 },
    acceptedComposeHashes: [composeHash],
  });
  const id6 = bound.lines.find((l) => l.id === "id-6");
  const gateway: Check[] = [
    ...base,
    ...held,
    { id: "id-6", status: id6?.status === "pass" ? "pass" : "fail", detail: id6?.detail ?? "E2EE v2.1 key binding" },
  ];
  tell(gateway.slice(-1));
  const keyset = bound.verification.keyset;
  if (!keyset || id6?.status !== "pass") throw new ChannelError("gateway", bound.verdict.line, gateway);
  try {
    createE2eeFetch({ transcript: bound });
  } catch (e) {
    throw new ChannelError("gateway", msg(e), gateway);
  }

  const { model, pinned } = await firstModel(models, (m) => nodesFor(m, fetchImpl, now, tell), step);

  const prov = report.attestation.source_provenance;
  return {
    at: now(),
    model,
    notAfter: Math.min(keyset.not_after * 1000, ...pinned.map((p) => p.expiresAt)),
    composeHash,
    reviewed: reviewed(composeHash),
    source: prov ? `${prov.repo_url ?? ""}@${prov.repo_commit ?? ""}` : "",
    keyset,
    digest: await computeKeysetDigest(keyset),
    gateway,
    pinned,
    transcript: bound,
  };
}
