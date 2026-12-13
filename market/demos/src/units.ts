import {
  EMPTY_PATHS,
  entriesOf,
  eventHeldUnit,
  type HeldRecord,
  isReading,
  latest,
  type Paths,
  record,
  retractPath,
  s,
  type Unit,
} from "@pol/app-kit";
import type { DemosCityBotRecord, DemosReceipt } from "./model.ts";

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

const CityBotBodySchema = s.object({
  id: s.string(64),
  name: s.string(120),
  icon: s.string(48),
  role: s.oneOf("general", "editor", "curator", "clerk"),
  prompt: s.string(4000),
  plugins: s.array(s.string(64), 32),
  removed: s.optional(s.boolean()),
});

export const CityBots = record("demos/bot", CityBotBodySchema);

export function receiptKeyOf(job: string, deliverableId: string, target: string): string {
  const clean = (part: string, max: number): string =>
    part
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .slice(0, max) || "x";
  return `${clean(job, 36)}~${clean(deliverableId, 36)}~${clean(target, 24)}`;
}

export function demosReceiptsUnit(city: string): Unit<Paths<HeldRecord>, readonly DemosReceipt[]> {
  return {
    key: "demos.receipts",
    reads: [{ to: city, type: "demos/receipt" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "demos/receipt") return state;
      if (rec.body !== undefined && isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const receipts: DemosReceipt[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Receipts.parse(entry.value);
        if (!parsed) continue;
        receipts.push({
          key: parsed.key,
          cid: parsed.cid,
          by: parsed.by,
          at: parsed.at,
          pending: parsed.pending,
          job: parsed.body.job,
          deliverableId: parsed.body.deliverableId,
          ...(parsed.body.bot ? { bot: parsed.body.bot } : {}),
          role: parsed.body.role,
          scope: "city",
          kind: parsed.body.kind,
          target: parsed.body.target,
          title: parsed.body.title,
          targetKeys: parsed.body.targetKeys,
        });
      }
      return receipts.sort(
        (a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );
    },
  };
}

export function demosBotsUnit(city: string): Unit<Paths<HeldRecord>, readonly DemosCityBotRecord[]> {
  return {
    key: "demos.bots",
    reads: [{ to: city, type: "demos/bot" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "demos/bot") return state;
      if (rec.body !== undefined && isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const bots: DemosCityBotRecord[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = CityBots.parse(entry.value);
        if (!parsed) continue;
        bots.push({
          key: parsed.key,
          cid: parsed.cid,
          by: parsed.by,
          at: parsed.at,
          pending: parsed.pending,
          id: parsed.body.id || parsed.key,
          name: parsed.body.name,
          icon: parsed.body.icon,
          role: parsed.body.role,
          prompt: parsed.body.prompt,
          plugins: parsed.body.plugins,
          removed: parsed.body.removed === true,
        });
      }
      return bots.sort(
        (a, b) =>
          b.at - a.at ||
          (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0) ||
          (a.by < b.by ? -1 : a.by > b.by ? 1 : 0) ||
          (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );
    },
  };
}
