import { sha384 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { nodesFor } from "../src/client/lib/ai/channel.ts";
import { PHALA } from "../src/client/lib/ai/trust.ts";
import { allowedOnChain, CHAIN_DOWN, measure } from "../src/client/lib/ai/upstream.ts";

const APP = "b8a4e3ed9324782a1327184c47049609ba4a6cd6";
const OTHER = "2222222222222222222222222222222222222222";
const COMPOSE = "4727f9daa8304c86a8280fecd003d26ce5458a23c72da2e23495b9242fd4ccd2";
const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
const word = (hex: string) => `0x${hex.replace(/^0x/, "").padStart(64, "0")}`;

interface Chain {
  allowed?: string[];
  owner?: string;
  down?: string[];
  differ?: string;
  empty?: boolean;
  status?: number;
  error?: boolean;
}

function chain({ allowed = [COMPOSE], owner = PHALA.upstreamOwner, down = [], differ, empty, status = 200, error }: Chain) {
  const asked: { rpc: string; to: string }[] = [];
  const fetchImpl = async (rpc: string, init?: RequestInit) => {
    if (down.includes(rpc)) throw new TypeError("Failed to fetch");
    const body = JSON.parse(String(init?.body)) as { params: [{ to: string; data: string }] };
    const { to, data } = body.params[0];
    asked.push({ rpc, to });
    if (error) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "execution reverted" } }));
    let result = word("");
    if (to === `0x${APP}` && data.startsWith(`0x${sel("allowedComposeHashes(bytes32)")}`))
      result = word(allowed.includes(data.slice(10)) ? "1" : "0");
    if (to === `0x${APP}` && data === `0x${sel("owner()")}`) result = word(owner);
    if (rpc === differ) result = word("2");
    if (empty) result = "0x";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status });
  };
  return { fetchImpl, asked };
}

const statuses = (checks: { id: string; status: string }[]) => checks.map((c) => [c.id, c.status]);

describe("the model node's on-chain allow list", () => {
  it("passes a pinned node app whose contract allows its measured code, under the pinned owner, asking every Ethereum RPC", async () => {
    const { fetchImpl, asked } = chain({});
    const checks = await allowedOnChain([APP], COMPOSE, fetchImpl);
    expect(statuses(checks)).toEqual([
      ["up-c0", "pass"],
      ["up-c1", "pass"],
      ["up-c2", "pass"],
    ]);
    expect(new Set(asked.map((a) => a.rpc))).toEqual(new Set(PHALA.upstreamRpcs));
    expect(asked.every((a) => a.to === `0x${APP}`)).toBe(true);
  });

  it("pins every node app Phala serves DeepSeek Flash from, so a pass does not hang on one node's hourly session", async () => {
    const apps = [
      "b8a4e3ed9324782a1327184c47049609ba4a6cd6",
      "9cf58b93a073030303b50de444769ad216759ae0",
      "013bae645e55def970b601a4d940706a023fd03e",
    ];
    for (const app of apps) {
      const asked: string[] = [];
      const fetchImpl = async (_rpc: string, init?: RequestInit) => {
        const { to, data } = (JSON.parse(String(init?.body)) as { params: [{ to: string; data: string }] }).params[0];
        asked.push(to);
        const result = data === `0x${sel("owner()")}` ? word(PHALA.upstreamOwner) : word("1");
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
      };
      const checks = await allowedOnChain([app], COMPOSE, fetchImpl);
      expect(statuses(checks)).toEqual([
        ["up-c0", "pass"],
        ["up-c1", "pass"],
        ["up-c2", "pass"],
      ]);
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((to) => to === `0x${app}`)).toBe(true);
    }
  });

  it("reads a 0x-prefixed, upper-case app id and compose hash the same way", async () => {
    const checks = await allowedOnChain([`0x${APP.toUpperCase()}`], `0x${COMPOSE.toUpperCase()}`, chain({}).fetchImpl);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("refuses an app that is not pinned, even when its own contract claims the pinned owner and allows the code", async () => {
    const { fetchImpl, asked } = chain({});
    const checks = await allowedOnChain([OTHER], COMPOSE, fetchImpl);
    expect(statuses(checks)).toEqual([["up-c0", "fail"]]);
    expect(asked).toEqual([]);
  });

  it("refuses a missing or repeated app id without asking the chain", async () => {
    const { fetchImpl, asked } = chain({});
    expect(statuses(await allowedOnChain([], COMPOSE, fetchImpl))).toEqual([["up-c0", "fail"]]);
    expect(statuses(await allowedOnChain([APP, APP], COMPOSE, fetchImpl))).toEqual([["up-c0", "fail"]]);
    expect(asked).toEqual([]);
  });

  it("refuses code the contract does not allow, such as a revoked earlier release", async () => {
    const checks = await allowedOnChain([APP], COMPOSE, chain({ allowed: [] }).fetchImpl);
    expect(checks.find((c) => c.id === "up-c1")?.status).toBe("fail");
  });

  it("refuses a contract owned by anyone but the pinned multisig", async () => {
    const checks = await allowedOnChain([APP], COMPOSE, chain({ owner: "0x1111111111111111111111111111111111111111" }).fetchImpl);
    expect(checks.find((c) => c.id === "up-c2")).toMatchObject({ status: "fail", detail: "0x1111111111111111111111111111111111111111" });
  });

  it("fails both chain checks closed when an RPC is unreachable, answers an error, has no contract or disagrees", async () => {
    const [first = "", second = ""] = PHALA.upstreamRpcs;
    const cases: [Chain, string][] = [
      [{ down: [first] }, CHAIN_DOWN],
      [{ status: 503 }, CHAIN_DOWN],
      [{ error: true }, "no result"],
      [{ empty: true }, `no app contract at 0x${APP}`],
      [{ differ: second }, "the RPCs disagree"],
    ];
    for (const [setup, why] of cases) {
      const checks = await allowedOnChain([APP], COMPOSE, chain(setup).fetchImpl);
      expect(statuses(checks)).toEqual([
        ["up-c0", "pass"],
        ["up-c1", "fail"],
        ["up-c2", "fail"],
      ]);
      expect(checks[1]?.detail).toContain(why);
    }
  });
});

const RUNTIME = 0x08000001;
const digestOf = (event: string, payload: string) => {
  const head = new Uint8Array(4);
  new DataView(head.buffer).setUint32(0, RUNTIME, true);
  return sha384(concatBytes(head, utf8ToBytes(":"), utf8ToBytes(event), utf8ToBytes(":"), Uint8Array.from(Buffer.from(payload, "hex"))));
};
const entry = (event: string, payload: string) => ({
  imr: 3,
  event_type: RUNTIME,
  event,
  event_payload: payload,
  digest: bytesToHex(digestOf(event, payload)),
});
const replayed = (entries: { imr: number; digest: string }[]) =>
  entries.filter((e) => e.imr === 3).reduce((mr, e) => sha384(concatBytes(mr, Buffer.from(e.digest, "hex"))), new Uint8Array(48));
const LOG = [{ imr: 0, event_type: 1, event: "", event_payload: "", digest: "00" }, entry("app-id", APP), entry("compose-hash", COMPOSE)];

describe("the model node's measured event log", () => {
  it("replays recomputed digests to RTMR3 and reads its payloads", () => {
    const m = measure(JSON.stringify(LOG), replayed(LOG));
    expect(m.ok).toBe(true);
    expect(m.payloads("app-id")).toEqual([APP]);
    expect(m.payloads("compose-hash")).toEqual([COMPOSE]);
  });

  it("refuses a payload rewritten under its original digest, which still replays to RTMR3", () => {
    const forged = LOG.map((e) => (e.event === "app-id" ? { ...e, event_payload: OTHER } : e));
    const m = measure(JSON.stringify(forged), replayed(forged));
    expect(m.ok).toBe(false);
    expect(m.why).toContain("does not match its digest");
    expect(m.payloads("app-id")).toEqual([]);
  });

  it("refuses a log that does not replay to RTMR3, a non-runtime RTMR3 event and an unknown version", () => {
    expect(measure(JSON.stringify(LOG), new Uint8Array(48)).ok).toBe(false);
    const foreign = [...LOG, { ...entry("x", "00"), event_type: 1 }];
    expect(measure(JSON.stringify(foreign), replayed(foreign)).why).toContain("not a runtime event");
    const odd = [...LOG, { ...entry("x", "00"), event_payload: "zz" }];
    expect(measure(JSON.stringify(odd), replayed(odd)).why).toContain("malformed");
    const bare = [...LOG, { imr: 3, event_type: RUNTIME, event: "x", event_payload: "00" }];
    expect(measure(JSON.stringify(bare), new Uint8Array(48)).why).toContain("malformed");
    const v2 = [...LOG, { ...entry("x", "00"), version: 2 }];
    expect(measure(JSON.stringify(v2), replayed(v2)).why).toContain("unsupported version");
  });
});

describe("an Ethereum outage while checking model nodes", () => {
  const NOW = Date.UTC(2026, 11, 3);
  const list = async (url: string) =>
    new Response(
      JSON.stringify(
        url.includes("/sessions?")
          ? { sessions: [{ session_id: "a", verifier_id: PHALA.upstreamVerifier, expires_at: (NOW + 3_600_000) / 1000 }] }
          : { session_id: "a", verifier_id: PHALA.upstreamVerifier, expires_at: (NOW + 3_600_000) / 1000 },
      ),
    );

  it("is reported as a network problem, not as nodes that failed verification", async () => {
    const down = async () => [{ id: "up-c1", status: "fail" as const, detail: `${CHAIN_DOWN}: rpc: HTTP 503` }];
    await expect(
      nodesFor(
        "phala/m",
        list,
        () => NOW,
        () => {},
        down,
      ),
    ).rejects.toMatchObject({ code: "network" });
  });

  it("stays a verification failure when only a remote-supplied detail mentions the outage", async () => {
    const spoof = async () => [{ id: "up-3", status: "fail" as const, detail: `${CHAIN_DOWN}.example` }];
    const r = await nodesFor(
      "phala/m",
      list,
      () => NOW,
      () => {},
      spoof,
    );
    expect(r.pinned).toEqual([]);
  });

  it("stays a verification failure when the chain answered and refused the node", async () => {
    const refused = async () => [{ id: "up-c1", status: "fail" as const, detail: `compose-hash ${COMPOSE}` }];
    const r = await nodesFor(
      "phala/m",
      list,
      () => NOW,
      () => {},
      refused,
    );
    expect(r.pinned).toEqual([]);
    expect(r.why).toContain("0/1 verified");
  });
});
