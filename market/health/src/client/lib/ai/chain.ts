import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { msg } from "./wait.ts";

export const strip = (h: string) => h.replace(/^0x/i, "").toLowerCase();

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class Unreachable extends Error {}

export async function ethCall(rpcs: readonly string[], to: string, sig: string, arg = "", fetchImpl: Fetch = fetch): Promise<string> {
  const data = `0x${bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8)}${arg}`;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] });
  const answers = await Promise.all(
    rpcs.map(async (rpc) => {
      let r: Response;
      try {
        r = await fetchImpl(rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
      } catch (e) {
        throw new Unreachable(`${new URL(rpc).host}: ${msg(e)}`);
      }
      if (!r.ok) throw new Unreachable(`${new URL(rpc).host}: HTTP ${r.status}`);
      const j: unknown = await r.json();
      const result = j && typeof j === "object" && "result" in j ? j.result : undefined;
      if (typeof result !== "string" || !/^0x[0-9a-f]*$/i.test(result)) throw new Error(`${new URL(rpc).host}: no result`);
      return result.toLowerCase();
    }),
  );
  if (!answers.length || answers.some((a) => a !== answers[0])) throw new Error("the RPCs disagree");
  return answers[0] as string;
}

export async function appContract(
  rpcs: readonly string[],
  app: string,
  compose: string,
  fetchImpl: Fetch = fetch,
): Promise<{ allowed: boolean; owner: string }> {
  const [allowed, owner] = await Promise.all([
    ethCall(rpcs, app, "allowedComposeHashes(bytes32)", strip(compose), fetchImpl),
    ethCall(rpcs, app, "owner()", "", fetchImpl),
  ]);
  if (allowed.length !== 66 || owner.length !== 66) throw new Error(`no app contract at ${app}`);
  return { allowed: BigInt(allowed) === 1n, owner: `0x${owner.slice(26)}` };
}
