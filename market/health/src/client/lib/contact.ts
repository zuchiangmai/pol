import type { Scratch } from "./account.ts";
import type { Net } from "./health/proto/request.ts";

const KEY = "contact";
const KEEP_EVERY_MS = 60_000;

export interface Contact {
  last(): Promise<number | null>;
}

export function withContact<N extends Pick<Net, "fetch">>(net: N, d: { kept: Scratch; now(): number }): { net: N; contact: Contact } {
  let at = 0;
  let saved = 0;
  const fetch: Net["fetch"] = async (input, init) => {
    const res = await net.fetch(input, init);
    if (res.ok) {
      at = d.now();
      if (at - saved >= KEEP_EVERY_MS) {
        saved = at;
        void d.kept.set(KEY, at).catch(() => {});
      }
    }
    return res;
  };
  return {
    net: { ...net, fetch },
    contact: {
      async last() {
        if (at) return at;
        const v = await d.kept.get(KEY).catch(() => null);
        return typeof v === "number" ? v : null;
      },
    },
  };
}
