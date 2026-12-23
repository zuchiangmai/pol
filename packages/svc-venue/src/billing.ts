import { createHash } from "node:crypto";
import type { AiBilling, AiBudget, CityServiceHub, RoutedChatRequest } from "@pol/svc-kit";
import { isDid } from "@pol/zu";
import type { VenueStore } from "./store.ts";

export interface VenueWork {
  readonly city?: string;
  readonly ledger: AiBudget;
  readonly payer: string;
  readonly accounts: ReadonlySet<string>;
  readonly task: string;
  readonly store: VenueStore;
  readonly microsPerMillionTokens?: number;
}

export function venueWork(
  store: VenueStore,
  ledger: AiBudget | undefined,
  city: string,
  refs: readonly string[],
  opts: { background?: boolean; microsPerMillionTokens?: number } = {},
): VenueWork | undefined {
  if (!ledger || refs.length === 0) return;
  const keys = [...new Set(refs)].sort();
  const accounts = new Set<string>();
  for (const ref of keys) {
    const reel = store.getReel(ref);
    if (reel?.billingCity !== city || !reel.payer || !isDid(reel.payer)) return;
    accounts.add(reel.payer);
  }
  const payer = opts.background ? city : accounts.size === 1 ? accounts.values().next().value : undefined;
  if (!payer) return;
  accounts.add(city);
  const task = createHash("sha256")
    .update(JSON.stringify(["venue", city, keys]))
    .digest("hex");
  return {
    city,
    ledger,
    store,
    payer: ledger.servicePayer(payer),
    task,
    accounts,
    ...(opts.microsPerMillionTokens ? { microsPerMillionTokens: opts.microsPerMillionTokens } : {}),
  };
}

export function cityArchiveWork(
  store: VenueStore,
  ledger: AiBudget | undefined,
  city: string,
  scopeKey: string,
  opts: { microsPerMillionTokens?: number } = {},
): VenueWork | undefined {
  if (!ledger || !isDid(city) || !scopeKey) return undefined;
  const accounts = new Set<string>([city]);
  const task = createHash("sha256")
    .update(JSON.stringify(["venue-archive", city, scopeKey]))
    .digest("hex");
  return {
    city,
    ledger,
    store,
    payer: ledger.servicePayer(city),
    task,
    accounts,
    ...(opts.microsPerMillionTokens ? { microsPerMillionTokens: opts.microsPerMillionTokens } : {}),
  };
}

export class VenueUnansweredError extends Error {
  constructor() {
    super("This venue request has already been submitted.");
  }
}

export function venueAttempt(work: VenueWork | undefined, purpose: string, step: string): AiBilling {
  if (!work) throw new Error("Venue processing requires a known billing account.");
  const { ledger, payer, task, accounts, microsPerMillionTokens } = work;
  let retry = false;
  for (const account of accounts) {
    let before: number | undefined;
    do {
      const page = ledger.history(account, { task, before, limit: 100 });
      for (const item of page.items) {
        if (item.service !== "venue" || item.step !== step) continue;
        if (item.state === "held") throw new Error("This venue request has already been submitted.");
        if (item.state !== "void") throw new VenueUnansweredError();
        retry = true;
      }
      before = page.next;
    } while (before !== undefined);
  }
  return {
    ledger,
    payer,
    task,
    service: "venue",
    purpose,
    step,
    ...(retry ? { reason: "retry" } : {}),
    ...(microsPerMillionTokens ? { microsPerMillionTokens } : {}),
  };
}

export function chatStep(purpose: string, request: RoutedChatRequest) {
  return createHash("sha256")
    .update(JSON.stringify([purpose, request]))
    .digest("hex");
}

export class VenueTruncatedError extends Error {
  constructor() {
    super("The venue response was incomplete.");
  }
}

export async function venueChat(
  hub: CityServiceHub,
  work: VenueWork,
  purpose: "translate" | "align_slides" | "deck_article" | "summary" | "judge_break" | "align_events",
  request: RoutedChatRequest,
): Promise<{ text: string }> {
  const step = chatStep(purpose, request);
  const previous = work.store.getChatAnswer(work.task, step);
  if (previous !== undefined) return { text: previous };
  const { text, cut } = await hub.chat({ ...request, billing: venueAttempt(work, purpose, step) });
  if (cut) throw new VenueTruncatedError();
  if (!text.trim()) throw new Error("The venue response was incomplete.");
  work.store.saveChatAnswer(work.task, step, text);
  return { text };
}
