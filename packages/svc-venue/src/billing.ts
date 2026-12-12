import { createHash } from "node:crypto";
import type { AiBilling, AiBudget } from "@pol/svc-kit";
import { isDid } from "@pol/zu";
import type { VenueStore } from "./store.ts";

export interface VenueWork {
  readonly ledger: AiBudget;
  readonly payer: string;
  readonly task: string;
}

export function venueWork(store: VenueStore, ledger: AiBudget | undefined, city: string, refs: readonly string[]): VenueWork | undefined {
  if (!ledger || refs.length === 0) return;
  const keys = [...new Set(refs)].sort();
  let payer: string | undefined;
  for (const ref of keys) {
    const reel = store.getReel(ref);
    if (reel?.billingCity !== city || !reel.payer || !isDid(reel.payer)) return;
    if (payer && payer !== reel.payer) return;
    payer = reel.payer;
  }
  if (!payer) return;
  const task = createHash("sha256")
    .update(JSON.stringify(["venue", city, keys]))
    .digest("hex");
  return { ledger, payer: ledger.servicePayer(payer), task };
}

export function venueAttempt(work: VenueWork | undefined, purpose: string, step: string): AiBilling {
  if (!work) throw new Error("Venue processing requires a known billing account.");
  const { ledger, payer, task } = work;
  let before: number | undefined;
  let retry = false;
  do {
    const page = ledger.history(payer, { task, before, limit: 100 });
    for (const item of page.items) {
      if (item.service !== "venue" || item.step !== step) continue;
      if (item.state !== "void") throw new Error("This venue request has already been submitted.");
      retry = true;
    }
    before = page.next;
  } while (before !== undefined);
  return { ledger, payer, task, service: "venue", purpose, step, ...(retry ? { reason: "retry" } : {}) };
}
