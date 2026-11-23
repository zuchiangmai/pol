// The two calls every service with a provider key has (ai, stt, art), so that one piece of code can ask any of them
// (packages/host svc-kit.ts answers them): whether the key is set and works, and setting it.

import type { CallShape } from "@pol/zu";

/** The `state` call every keyed service has: for coordinators, never the key itself. */
export const STATE_CALL = {
  doc: "Says whether this service's provider key is set and works, and what the provider last said about it. For coordinators.",
  args: {
    type: "map",
    fields: { check: { type: "boolean", doc: "Ask the provider now, with a request that costs nothing, before answering." } },
  },
  ret: {
    type: "map",
    req: ["key", "provider"],
    fields: {
      key: {
        type: "string",
        doc: "ok, missing, invalid (refused by the provider), empty (no balance), unknown (not asked yet) or unreachable (the provider could not be reached when last asked).",
      },
      at: { type: "integer", doc: "When the provider last said what key says, in milliseconds; 0 when it has not." },
      from: { type: "string", doc: "city (set by a coordinator), host (the host's environment), or empty with no key." },
      provider: { type: "string" },
      model: { type: "string" },
      probed: {
        type: "integer",
        doc: "When the host last asked the provider about the key on its own, in milliseconds; 0 when it has not.",
      },
      balance: {
        type: "string",
        doc: "What is left on the account as the provider last told it, a decimal number such as 110.00; absent when it tells none.",
      },
      currency: { type: "string", doc: "The balance's currency, an ISO 4217 code such as CNY or USD." },
      failed: {
        type: "map",
        req: ["word", "status", "at"],
        doc: "The last call or probe that failed at the provider.",
        fields: {
          word: { type: "string", doc: "svc.md's word the call failed with, such as busy." },
          status: { type: "integer", doc: "The provider's HTTP status; 0 when it could not be reached." },
          at: { type: "integer", doc: "When, in milliseconds." },
        },
      },
    },
  },
} as const satisfies CallShape;

/** The `key` call every keyed service has: for coordinators; it never answers the key. */
export const KEY_CALL = {
  doc: "Sets the city's own key for this service's provider, kept by the host only and tried at once; an empty key goes back to the host's own. For coordinators.",
  args: { type: "map", req: ["key"], fields: { key: { type: "string" } } },
  ret: STATE_CALL.ret,
} as const satisfies CallShape;
