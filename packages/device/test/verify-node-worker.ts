// A worker of the verification pool (verify-pool.ts) on Node's worker threads, for measure-firstread.ts: the same
// checks the browser's verify.worker.ts runs.

import { parentPort } from "node:worker_threads";
import { decode } from "@pol/zu";
import { preCheck, type VerifyRequest } from "../src/verify-pool.ts";

parentPort?.on("message", (msg: VerifyRequest) => {
  void (async () => {
    const verdicts: (string | null)[] = [];
    for (const bytes of msg.headers) {
      try {
        verdicts.push((await preCheck(decode(bytes), msg.dev)) ?? null);
      } catch (err) {
        verdicts.push(`shape: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    parentPort?.postMessage({ id: msg.id, verdicts });
  })();
});
