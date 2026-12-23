import { randomUUID } from "node:crypto";
import type { AiAttempt, AiBudget, AiReceipt } from "./ai-budget.ts";
import { SvcFailure } from "./provider.ts";
import { ProviderError } from "./svc-kit.ts";

export interface AiBilling
  extends Pick<AiAttempt, "payer" | "service" | "purpose" | "task" | "step" | "group" | "reason" | "bot" | "taskLimitMicros"> {
  readonly ledger: AiBudget;
  readonly microsPerMillionTokens?: number;
}

export type AiQuote = Pick<AiAttempt, "provider" | "model" | "price" | "ceiling" | "bytes">;

export class AiPreflightError extends SvcFailure {}

export class ChargedFailure extends ProviderError {
  override readonly cause: Error;
  readonly usage: AiReceipt;
  constructor(error: Error, usage: AiReceipt) {
    super(
      error instanceof ProviderError ? error.provider : "AI",
      error instanceof ProviderError ? error.status : 502,
      error instanceof ProviderError ? error.said : error.message,
    );
    this.cause = error;
    this.usage = { ...usage, failed: true };
  }
}

export function billingAttempt(billing: AiBilling, reason?: string): AiBilling {
  return { ...billing, group: billing.group ?? randomUUID(), ...(reason ? { reason } : {}) };
}

function refused(err: unknown): AiReceipt | undefined {
  if (err instanceof ChargedFailure) return err.usage;
  if (err instanceof ProviderError && [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(err.status))
    return { cost: 0, source: "waived", failed: true };
  return undefined;
}

export async function runBillable<T>(
  billing: AiBilling | undefined,
  quote: AiQuote,
  execute: (accepted: (receipt: string) => void) => Promise<T>,
  receipt: (value: T) => AiReceipt | undefined,
): Promise<T> {
  if (!billing) return execute(() => {});
  const { ledger, microsPerMillionTokens: _, ...call } = billing;
  const id = randomUUID();
  try {
    ledger.reserve({ ...call, ...quote, id });
  } catch (e) {
    if (e instanceof SvcFailure && (e.word === "full" || e.word === "busy"))
      throw new AiPreflightError(e.word, e.message, e.issue ?? { kind: "reservation" });
    throw new SvcFailure("busy", "AI spending could not be reserved. Try again later.", { kind: "reservation" });
  }
  function apply(payment?: AiReceipt) {
    try {
      if (payment) ledger.settle(id, payment);
      else ledger.pending(id);
    } catch {
      try {
        ledger.pending(id);
      } catch {
        throw new SvcFailure("busy", "The AI ledger is unavailable. Your request has been reserved.", { kind: "settlement" });
      }
      throw new SvcFailure("busy", "This AI request is waiting for a billing check.", { kind: "settlement" });
    }
  }
  let result: T;
  try {
    result = await ledger.runReserved(id, execute);
  } catch (e) {
    apply(refused(e));
    if (e instanceof ChargedFailure && !(e.cause instanceof ProviderError)) throw e.cause;
    throw e;
  }
  let payment: AiReceipt | undefined;
  try {
    payment = receipt(result);
  } catch (e) {
    apply();
    throw e;
  }
  apply(payment);
  return result;
}

export function runPricedRequest<T>(
  billing: AiBilling | undefined,
  provider: string,
  price: number | undefined,
  execute: () => Promise<T>,
  identify?: (answer: T) => string | null,
): Promise<T> {
  return runBillable(
    billing,
    { provider, ceiling: price, price: price === undefined ? "unknown" : `micros/request=${price}` },
    execute,
    (answer) => {
      if (price === undefined) return;
      const id = identify?.(answer);
      const receipt = id && /^[a-zA-Z0-9_.:-]{1,256}$/.test(id) ? id : undefined;
      return { source: "configured", cost: price, units: 1, estimated: true, ...(receipt ? { receipt } : {}) };
    },
  );
}
