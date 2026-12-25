import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  createAssistantMessageEventStream,
  createProvider,
  type Model,
  type Models,
  type ModelsSimpleStreamOptions,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import type { ConversationScope } from "./collab.ts";

/** One request to a model, before it is sent. */
export interface ModelRequest {
  readonly scope: ConversationScope;
  readonly provider: string;
  readonly model: string;
  readonly context: Context;
}

/** Calls `send` if the request may be made, and counts what it used. What it throws ends the run, with that message. */
export type MeterModel = (request: ModelRequest, send: () => Promise<AssistantMessage>) => Promise<AssistantMessage>;

const NOTHING_USED: AssistantMessage["usage"] = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function refusal(model: Model<Api>, err: unknown): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: NOTHING_USED,
    stopReason: "error",
    errorMessage: err instanceof Error ? err.message : String(err),
    timestamp: Date.now(),
  };
}

export function meteredModels(
  models: Models,
  meter: MeterModel,
  scopeOf: (sessionId: string | undefined) => Promise<ConversationScope>,
): Models {
  const streamSimple = (model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions): AssistantMessageEventStream => {
    const shown = createAssistantMessageEventStream();
    const send = async (): Promise<AssistantMessage> => {
      const events = models.streamSimple(model, context, options);
      for await (const event of events) if (event.type !== "done" && event.type !== "error") shown.push(event);
      return events.result();
    };
    const run = async (): Promise<AssistantMessage> => {
      const configured = await models.getAuth(model).catch(() => undefined);
      if (!configured) return send();
      const scope = await scopeOf(options?.sessionId);
      return meter({ scope, provider: model.provider, model: model.id, context }, send);
    };
    void run()
      .catch((err: unknown) => refusal(model, err))
      .then((message) => {
        const { stopReason: reason } = message;
        if (reason === "error" || reason === "aborted") shown.push({ type: "error", reason, error: message });
        else shown.push({ type: "done", reason: reason === "pending" ? "stop" : reason, message });
      });
    return shown;
  };
  const metered: Pick<Models, "streamSimple" | "completeSimple"> = {
    streamSimple,
    completeSimple: (model, context, options) => streamSimple(model, context, options).result(),
  };
  return new Proxy(models, {
    get(target, key) {
      if (key === "streamSimple" || key === "completeSimple") return metered[key];
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Every built-in provider, with DeepSeek reached at `baseUrl` and its key read from `key` at each request. */
export function deepSeekModels({ baseUrl, key }: { readonly baseUrl: string; readonly key: () => string | undefined }): MutableModels {
  const models = builtinModels();
  models.setProvider(
    createProvider({
      id: "deepseek",
      name: "DeepSeek",
      baseUrl,
      auth: {
        apiKey: {
          name: "DeepSeek API key",
          resolve: async () => {
            const apiKey = key();
            return apiKey === undefined ? undefined : { auth: { apiKey }, source: "city" };
          },
        },
      },
      models: Object.values(DEEPSEEK_MODELS).map((model) => ({ ...model, baseUrl })),
      api: openAICompletionsApi(),
    }),
  );
  return models;
}
