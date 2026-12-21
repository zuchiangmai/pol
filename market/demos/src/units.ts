import { eventHeldUnit, type HeldRecord, hashCommandInput, type Paths, record, s, type Unit } from "@pol/app-kit";

export function demosEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "demos.events");
}

const ReceiptBodySchema = s.object({
  job: s.string(120),
  deliverableId: s.string(120),
  bot: s.optional(s.string(80)),
  role: s.oneOf("general", "editor", "curator", "clerk"),
  scope: s.oneOf("self", "city"),
  kind: s.oneOf("post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"),
  target: s.oneOf("post_draft", "post_note", "archive_item", "bulletin_notice", "plugin_command"),
  title: s.string(300),
  targetKeys: s.array(s.string(200), 40),
});

export const Receipts = record("demos/receipt", ReceiptBodySchema);

export function receiptKeyOf(job: string, deliverableId: string, target: string): string {
  const clean = (part: string, max: number): string =>
    part
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .slice(0, max) || "x";
  return `${clean(job, 36)}~${clean(deliverableId, 36)}~${clean(target, 24)}`;
}

export function actionReceiptKey(job: string, deliverableId: string, actionId?: string) {
  const base = receiptKeyOf(job, deliverableId, "plugin_command");
  return actionId ? base + "~" + hashCommandInput({ actionId }).slice(-16) : base;
}
