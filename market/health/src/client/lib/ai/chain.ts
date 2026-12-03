import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** An RPC could not be reached or answered with an HTTP error: the network failed, not the check. */
export class Unreachable extends Error {}

/** An `eth_call` asked of every RPC; any disagreement or failure throws, so one lying RPC can't forge an answer. */
export async function ethCall(rpcs: readonly string[], to: string, sig: string, arg = "", fetchImpl: Fetch = fetch): Promise<string> {
  const data = `0x${bytesToHex(keccak_256(utf8ToBytes(sig))).slice(0, 8)}${arg}`;
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] });
  const answers = await Promise.all(
    rpcs.map(async (rpc) => {
      let r: Response;
      try {
        r = await fetchImpl(rpc, { method: "POST", headers: { "content-type": "application/json" }, body });
      } catch (e) {
        throw new Unreachable(`${new URL(rpc).host}: ${e instanceof Error ? e.message : String(e)}`);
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
