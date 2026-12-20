import { resolveCompletionMaxTokens } from "rakazo-context";
import type { AiReceipt } from "./ai-budget.ts";
import { type AiBilling, type AiQuote, billingAttempt, ChargedFailure, runBillable } from "./ai-execution.ts";
import type { ModelTarget } from "./catalog.ts";
import { chatTokenField, modelMetadata } from "./model-metadata.ts";
import { catalogCost, type ModelUsage, meterChat, projectedInput } from "./model-usage.ts";
import type { RoutedChatAnswer, RoutedChatRequest } from "./router.ts";
import { asObject, ProviderError, providerJson } from "./svc-kit.ts";

function requestSizes(req: RoutedChatRequest, body: Record<string, unknown>, requestBytes: number) {
  let messageBytes = 0;
  let resultBytes = 0;
  let imageBytes = 0;
  for (const message of req.messages) {
    if (message.role === "tool") resultBytes += Buffer.byteLength(message.content);
    else messageBytes += Buffer.byteLength(message.content);
    if (message.tool_calls) messageBytes += Buffer.byteLength(JSON.stringify(message.tool_calls));
    for (const image of message.images ?? []) imageBytes += Buffer.byteLength(image);
  }
  const definitionBytes = body.tools ? Buffer.byteLength(JSON.stringify(body.tools)) : 0;
  return { requestBytes, messageBytes, resultBytes, definitionBytes, imageBytes };
}

function budgetForChat(target: ModelTarget, req: RoutedChatRequest, body: Record<string, unknown>, at: Date) {
  const first = modelMetadata(target, at);
  const overhead = 256 + 16 * req.messages.length;
  const max = first.maxTokens ?? Infinity;
  const cap = chatTokenField(target.provider);
  const requested = body[cap] ?? req.maxTokens;
  const fallbackOutput = resolveCompletionMaxTokens(
    first.maxTokens,
    undefined,
    undefined,
    req.think === true && first.reasoning !== false,
    first.contextWindow,
  );
  const output = Math.min(max, typeof requested === "number" ? requested : fallbackOutput);
  const request = { ...body, [cap]: output };
  const requestBytes = Buffer.byteLength(JSON.stringify(request));
  const input = Math.min(first.contextWindow ?? Infinity, projectedInput(target, req, requestBytes, 1, true) + overhead);
  const tariff = modelMetadata(target, at, input).cost;
  const configured = req.billing?.microsPerMillionTokens;
  const rate =
    tariff ??
    (configured && configured > 0
      ? { input: configured / 1e6, output: configured / 1e6, cacheRead: configured / 1e6, cacheWrite: configured / 1e6 }
      : undefined);
  const quote: AiQuote = {
    ...(req.billing ? { bytes: requestSizes(req, body, requestBytes) } : {}),
    provider: target.provider,
    model: target.model,
    ...(rate
      ? {
          ceiling: Math.ceil(input * Math.max(rate.input, rate.cacheWrite, rate.cacheRead) + output * rate.output),
          price: JSON.stringify({ at: at.getTime(), source: tariff ? "catalog" : "configured", usdPerMillion: rate, input, output }),
        }
      : {}),
  };
  return { quote, request };
}

export function chatReceipt(billing: AiBilling, usage: ModelUsage | undefined, receipt?: string, failed = false): AiReceipt | undefined {
  if (!usage) return;
  const native = usage.costSource === "provider";
  const unit = billing.microsPerMillionTokens;
  const cost = usage.costMicros ?? (unit && unit > 0 ? Math.round(((usage.inputTokens + usage.outputTokens) * unit) / 1e6) : undefined);
  if (cost === undefined) return;
  return {
    cost,
    source: usage.costSource ?? "configured",
    ...(!native && usage.estimated ? { provisional: true } : {}),
    estimated: !native || usage.estimated,
    ...(receipt ? { receipt } : {}),
    input: usage.inputTokens,
    output: usage.outputTokens,
    read: usage.cacheReadTokens,
    write: usage.cacheWriteTokens,
    ...(usage.reasoningTokens !== undefined ? { reasoning: usage.reasoningTokens } : {}),
    failed,
  };
}

export interface StreamUsage {
  usage: Record<string, unknown>;
  id?: string;
  created?: number;
}

export function chatAttempt(options: {
  provider: string;
  label: string;
  model: string;
  req: RoutedChatRequest;
  body: Record<string, unknown>;
  send: (body: Record<string, unknown>) => Promise<Response>;
  parse: (
    res: Response,
    answer: Record<string, unknown> | undefined,
    report: StreamUsage,
    req: RoutedChatRequest,
  ) => Promise<RoutedChatAnswer>;
  compatibility?: boolean;
}): Promise<RoutedChatAnswer> {
  const { provider, label, model, req, body, send, parse } = options;
  const billing = req.billing ? billingAttempt(req.billing, options.compatibility ? "compatibility" : undefined) : undefined;
  const target = { provider, model };
  const at = new Date();
  const freeze = (usage: ModelUsage) => (usage.costSource === "provider" ? usage : { ...usage, ...catalogCost(target, usage, at) });
  const { quote, request } = billing ? budgetForChat(target, req, body, at) : { quote: target, request: body };
  let receipt: string | undefined;
  return runBillable(
    billing,
    quote,
    async () => {
      const res = await send(request);
      if (billing) receipt = res.headers.get("x-request-id") ?? res.headers.get("request-id") ?? undefined;
      const raw = billing && !res.ok ? res.clone() : undefined;
      const report: StreamUsage = { usage: {} };
      const streaming =
        !!(req.onDelta || req.onThinkingDelta || req.onToolCallDelta || req.onPiAiEvent) &&
        res.headers.get("content-type")?.toLowerCase().includes("text/event-stream") &&
        res.body;
      let data: Record<string, unknown> | undefined;
      try {
        if (!res.ok || !streaming) data = asObject(await providerJson(label, res));
        if (!receipt && typeof data?.id === "string") receipt = data.id;
        const answer = await parse(res, data, report, req);
        receipt ??= report.id;
        return billing && answer.usage ? { ...answer, usage: freeze(answer.usage) } : answer;
      } catch (e) {
        if (billing && streaming && Object.keys(report.usage).length) {
          const actual = meterChat(target, req, "", undefined, report.usage, report.created);
          const payment = chatReceipt(billing, freeze(actual.usage), receipt ?? report.id, true);
          if (payment)
            throw new ChargedFailure(
              e instanceof ProviderError ? e : new ProviderError(label, 502, "stream interrupted"),
              payment.source === "provider" ? payment : { ...payment, provisional: true },
            );
        }
        if (billing && e instanceof ProviderError) {
          data ??= asObject(await raw?.json().catch(() => undefined));
          const usage = asObject(data?.usage);
          if (usage) {
            const actual = meterChat(target, req, "", undefined, usage, data?.created);
            const payment = chatReceipt(billing, freeze(actual.usage), receipt ?? (typeof data?.id === "string" ? data.id : undefined));
            if (payment) throw new ChargedFailure(e, payment);
          }
        }
        throw e;
      }
    },
    (answer) =>
      billing ? chatReceipt(billing, answer.usage, receipt, answer.cut || (!answer.text.trim() && !answer.calls?.length)) : undefined,
  );
}

export function runChatAdapter<T extends { tokens: number; cut: boolean; usage?: ModelUsage }>(
  adapter: { readonly provider: string; readonly model: string; readonly metersAttempts?: boolean },
  req: RoutedChatRequest,
  execute: (billing?: AiBilling) => Promise<T>,
): Promise<T> {
  const { billing } = req;
  if (!billing || adapter.metersAttempts) return execute(billing);
  const target = { provider: adapter.provider.toLowerCase(), model: adapter.model };
  const { quote } = budgetForChat(target, req, { messages: req.messages, tools: req.tools }, new Date());
  return runBillable(
    billing,
    quote,
    () => execute(),
    (answer) => {
      if (answer.usage) return chatReceipt(billing, answer.usage, undefined, answer.cut);
      const unit = billing.microsPerMillionTokens;
      if (!unit || unit <= 0 || !Number.isSafeInteger(answer.tokens) || answer.tokens <= 0) return;
      return {
        source: "configured",
        cost: Math.round((unit * answer.tokens) / 1e6),
        units: answer.tokens,
        estimated: true,
        failed: answer.cut,
      };
    },
  );
}
