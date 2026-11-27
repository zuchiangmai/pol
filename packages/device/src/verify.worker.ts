import { decode } from "@pol/zu";
import { preCheck, type VerifyRequest, type VerifyResponse } from "./verify-pool.ts";

interface VerifyScope {
  postMessage(message: VerifyResponse): void;
  onmessage: ((event: MessageEvent<VerifyRequest>) => void) | null;
}

const scope: VerifyScope = self as VerifyScope;

scope.onmessage = (event) => {
  const { id, dev, headers } = event.data;
  void (async () => {
    const verdicts: (string | null)[] = [];
    for (const bytes of headers) {
      try {
        verdicts.push((await preCheck(decode(bytes), dev)) ?? null);
      } catch (err) {
        verdicts.push(`shape: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    scope.postMessage({ id, verdicts });
  })();
};
