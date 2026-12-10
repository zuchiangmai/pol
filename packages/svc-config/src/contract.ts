import { type CallShape, type FieldShape, service } from "@pol/zu";

const FIELD_STATE = {
  type: "map",
  req: ["name", "label", "envName", "set", "from"],
  fields: {
    name: { type: "string" },
    label: { type: "string" },
    envName: { type: "string" },
    set: { type: "boolean" },
    from: { type: "string" },
  },
} as const satisfies FieldShape;

const PROVIDER_ITEM = {
  type: "map",
  req: ["id", "label", "category", "summary", "custom", "status", "from", "at", "fields", "powers"],
  fields: {
    id: { type: "string" },
    label: { type: "string" },
    category: { type: "string" },
    summary: { type: "string" },
    custom: { type: "boolean" },
    baseUrl: { type: "string" },
    status: { type: "string" },
    from: { type: "string" },
    at: { type: "integer" },
    balance: { type: "string" },
    currency: { type: "string" },
    fields: { type: "list", items: FIELD_STATE },
    powers: { type: "list", items: { type: "string" } },
  },
} as const satisfies FieldShape;

const TARGET_SHAPE = {
  type: "map",
  req: ["provider", "model"],
  fields: {
    provider: { type: "string" },
    model: { type: "string" },
    zdr: { type: "boolean" },
  },
} as const satisfies FieldShape;

const CUSTOM_PROVIDER_SHAPE = {
  type: "map",
  req: ["id", "label", "baseUrl", "models"],
  fields: {
    id: { type: "string" },
    label: { type: "string" },
    baseUrl: { type: "string" },
    models: { type: "list", items: { type: "string" } },
  },
} as const satisfies FieldShape;

const PROFILE_POLICY_SHAPE = {
  type: "map",
  fields: {
    who: { type: "string" },
    think: { type: "boolean" },
    capabilities: { type: "list", items: { type: "string" } },
    plugins: { type: "list", items: { type: "string" } },
  },
} as const satisfies FieldShape;

const PROFILES_SHAPE = {
  type: "map",
  fields: {
    writing: PROFILE_POLICY_SHAPE,
    assistant: PROFILE_POLICY_SHAPE,
    curation: PROFILE_POLICY_SHAPE,
    operations: PROFILE_POLICY_SHAPE,
  },
} as const satisfies FieldShape;

const ROUTES_SHAPE = {
  type: "map",
  req: ["ai", "art", "stt", "customProviders"],
  fields: {
    ai: {
      type: "map",
      req: ["main", "fallbacks"],
      fields: {
        main: TARGET_SHAPE,
        fallbacks: { type: "list", items: TARGET_SHAPE },
        fast: TARGET_SHAPE,
        vision: TARGET_SHAPE,
        writing: TARGET_SHAPE,
        assistant: TARGET_SHAPE,
        curation: TARGET_SHAPE,
        operations: TARGET_SHAPE,
      },
    },
    art: TARGET_SHAPE,
    stt: TARGET_SHAPE,
    customProviders: { type: "list", items: CUSTOM_PROVIDER_SHAPE },
    profiles: PROFILES_SHAPE,
  },
} as const satisfies FieldShape;

const RESOLVED_SHAPE = {
  type: "map",
  req: ["aiMain", "aiFast", "aiVision", "art", "stt"],
  fields: {
    aiMain: { type: "list", items: TARGET_SHAPE },
    aiFast: { type: "list", items: TARGET_SHAPE },
    aiVision: { type: "list", items: TARGET_SHAPE },
    aiWriting: { type: "list", items: TARGET_SHAPE },
    aiAssistant: { type: "list", items: TARGET_SHAPE },
    aiCuration: { type: "list", items: TARGET_SHAPE },
    aiOperations: { type: "list", items: TARGET_SHAPE },
    art: { type: "list", items: TARGET_SHAPE },
    stt: { type: "list", items: TARGET_SHAPE },
  },
} as const satisfies FieldShape;

const STATE_RET = {
  type: "map",
  req: ["providers", "routes", "resolved"],
  fields: {
    providers: { type: "list", items: PROVIDER_ITEM },
    routes: ROUTES_SHAPE,
    resolved: RESOLVED_SHAPE,
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "config",
  doc: "Coordinator control plane for categorized third-party provider credentials, custom endpoints, and multi-model capability routing.",
  calls: {
    state: {
      doc: "Reads all provider key standings (never raw keys), routing tables, and resolved fallback chains. Coordinators only.",
      args: {
        type: "map",
        fields: {
          check: { type: "boolean" },
          provider: { type: "string" },
        },
      },
      ret: STATE_RET,
    },
    "set-key": {
      doc: "Sets or clears credentials for one built-in or custom provider and probes it immediately. Coordinators only.",
      args: {
        type: "map",
        req: ["provider", "values"],
        fields: {
          provider: { type: "string" },
          values: { type: "any" },
        },
      },
      ret: STATE_RET,
    },
    "set-routes": {
      doc: "Updates non-secret capability routing slots and fallback chains. Coordinators only.",
      args: {
        type: "map",
        fields: {
          aiMain: TARGET_SHAPE,
          aiFallbacks: { type: "list", items: TARGET_SHAPE },
          aiFast: TARGET_SHAPE,
          clearAiFast: { type: "boolean" },
          aiVision: TARGET_SHAPE,
          clearAiVision: { type: "boolean" },
          aiWriting: TARGET_SHAPE,
          clearAiWriting: { type: "boolean" },
          aiAssistant: TARGET_SHAPE,
          clearAiAssistant: { type: "boolean" },
          aiCuration: TARGET_SHAPE,
          clearAiCuration: { type: "boolean" },
          aiOperations: TARGET_SHAPE,
          clearAiOperations: { type: "boolean" },
          art: TARGET_SHAPE,
          stt: TARGET_SHAPE,
          profiles: PROFILES_SHAPE,
        },
      },
      ret: STATE_RET,
    },
    "save-custom": {
      doc: "Adds or updates a custom OpenAI-compatible provider endpoint and optional API key. Coordinators only.",
      args: {
        type: "map",
        req: ["id", "label", "baseUrl", "models"],
        fields: {
          id: { type: "string" },
          label: { type: "string" },
          baseUrl: { type: "string" },
          models: { type: "list", items: { type: "string" } },
          key: { type: "string" },
        },
      },
      ret: STATE_RET,
    },
    "remove-custom": {
      doc: "Removes a custom provider endpoint and clears its stored key. Coordinators only.",
      args: {
        type: "map",
        req: ["id"],
        fields: {
          id: { type: "string" },
        },
      },
      ret: STATE_RET,
    },
  } as const satisfies Record<string, CallShape>,
});
