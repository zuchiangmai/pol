import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { custody } from "../src/client/lib/ai/custody.ts";
import { PHALA } from "../src/client/lib/ai/trust.ts";
import live from "./fixtures/phala-gateway-custody.json" with { type: "json" };

const APP = "6d86f66284694c6aa0db98edcf538248aeb3f10f";
const COMPOSE = "13af36ec0cfa0862bed46d765e7a0a9e2a77e18e91f084922677b250cb146641";
const sel = (sig: string) => bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8);
const word = (hex: string) => `0x${hex.replace(/^0x/, "").padStart(64, "0")}`;
const hex = (s: string) => bytesToHex(utf8ToBytes(s));

const attestation = {
  evidence: {
    event_log: JSON.stringify([
      { imr: 3, event: "app-id", event_payload: APP },
      { imr: 3, event: "key-provider", event_payload: hex(JSON.stringify({ name: "kms", id: PHALA.kmsCa })) },
    ]),
    key_custody: { provider: "dstack-kms", keys: [] },
  },
  workload_keyset: {},
};

function chain(answer: (data: string) => string) {
  const asked: string[] = [];
  const fetchImpl = async (rpc: string, init: RequestInit) => {
    asked.push(rpc);
    const { params } = JSON.parse(String(init.body)) as { params: [{ to: string; data: string }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: answer(params[0].data) }));
  };
  return { asked, fetchImpl };
}

describe("gateway key custody", () => {
  it("accepts the gateway app on the pinned KMS when its contract allows the compose hash under the pinned owner", async () => {
    const { asked, fetchImpl } = chain((data) => (data.startsWith(`0x${sel("owner()")}`) ? word(PHALA.appOwner) : word("1")));
    const out = await custody(attestation, COMPOSE, fetchImpl);
    expect(out.find((c) => c.id === "id-5a")?.status).toBe("pass");
    expect(out.find((c) => c.id === "id-5d")?.status).toBe("pass");
    expect(out.find((c) => c.id === "id-5e")?.status).toBe("pass");
    expect(new Set(asked)).toEqual(new Set(PHALA.rpcs));
  });

  it("fails with a clear reason, not a crash, when the chain has no contract at the gateway's app-id", async () => {
    const { fetchImpl } = chain(() => "0x");
    const out = await custody(attestation, COMPOSE, fetchImpl);
    expect(out.find((c) => c.id === "id-5d")).toEqual({ id: "id-5d", status: "fail", detail: `no app contract at 0x${APP}` });
  });

  it("refuses a gateway whose key provider is a KMS other than the pinned one", async () => {
    const other = { ...attestation, evidence: { ...attestation.evidence } };
    other.evidence.event_log = JSON.stringify([
      { imr: 3, event: "app-id", event_payload: APP },
      { imr: 3, event: "key-provider", event_payload: hex(JSON.stringify({ name: "kms", id: "3059" })) },
    ]);
    const out = await custody(other, COMPOSE, chain(() => word("1")).fetchImpl);
    expect(out.find((c) => c.id === "id-5a")?.status).toBe("fail");
  });

  it("traces every key the live gateway holds to the pinned KMS root and lists it in the attested keyset", async () => {
    const real = {
      evidence: { event_log: JSON.stringify(live.event_log), key_custody: live.key_custody },
      workload_keyset: live.workload_keyset,
    };
    const out = await custody(
      real,
      COMPOSE,
      chain((data) => (data.startsWith(`0x${sel("owner()")}`) ? word(PHALA.appOwner) : word("1"))).fetchImpl,
    );
    expect(out.filter((c) => c.id === "id-5b").map((c) => [c.detail, c.status])).toEqual([
      ["receipt", "pass"],
      ["e2ee-secp256k1", "pass"],
      ["e2ee-x25519", "pass"],
    ]);
    expect(out.every((c) => c.status === "pass")).toBe(true);
  });

  it("refuses the live keys when one signature in a chain is altered", async () => {
    const [first, ...rest] = live.key_custody.keys;
    if (!first) throw new Error("fixture has no keys");
    const [appSig = "", kmsSig = ""] = first.signature_chain;
    const flipped = `${kmsSig.slice(0, 10)}${kmsSig[10] === "0" ? "1" : "0"}${kmsSig.slice(11)}`;
    const real = {
      evidence: {
        event_log: JSON.stringify(live.event_log),
        key_custody: { ...live.key_custody, keys: [{ ...first, signature_chain: [appSig, flipped] }, ...rest] },
      },
      workload_keyset: live.workload_keyset,
    };
    const out = await custody(real, COMPOSE, chain(() => word("1")).fetchImpl);
    expect(out.find((c) => c.id === "id-5b" && c.detail?.startsWith("receipt"))?.status).toBe("fail");
  });
});
