import type { projectChat } from "../chat.ts";
import { type DemosSnapshot, eventReceiptCode, previewDeliverable } from "../model.ts";
import { actionReceiptKey } from "../units.ts";
import type { EventNotice } from "./event-rules.ts";

type Row = ReturnType<typeof projectChat>["rows"][number] | { notice: EventNotice };
type Viewer = Pick<DemosSnapshot, "me" | "scope" | "receipts"> & { activeBot: { id: string } };

function publicationReminder(text: string) {
  const end = text.trimEnd();
  const boundary = end.slice(0, -1).search(/[。！？\n.!?][^。！？\n.!?]*$/u);
  const prompt = end.slice(boundary + 1).trimStart();
  if (!prompt || prompt.length > 120) return;
  if (
    !/^(?:[请請]|你可以|您可以)?(?:先|直接)?(?:在(?:下方)?(?:活[动動])?卡片?[中里裡上])?(?:(?:[检檢]查|核[对對]|[预預][览覽])(?:[和或并並]修改)?(?:信息)?[，,、]?)?(?:[确確][认認](?:[后後](?:才[会會]|再|[将將]|才|[会會])?)?|活[动動]尚未)[发發][布佈][。！!]?$/u.test(
      prompt,
    ) &&
    !/^(?:please )?(?:review (?:and |then ))?confirm (?:to |and )?publish(?: the event)?[.!]?$/iu.test(prompt)
  )
    return;
  return { visible: end.slice(0, boundary + 1).trimEnd(), prompt };
}

export function publishedPrompts(rows: readonly Row[], { me, scope, activeBot, receipts }: Viewer) {
  const result = new Map<number, { key: string; visible: string; prompt: string }>();
  if (!me || scope !== "self" || !receipts.length) return result;
  const issued = new Map<string, { at: number; local: boolean }>();
  for (const r of receipts) {
    if (
      r.scope === "self" &&
      r.by === me &&
      r.bot === activeBot.id &&
      r.target === "plugin_command" &&
      r.kind === "plugin_actions" &&
      r.targetKeys[0] === "events.create" &&
      r.targetKeys[1] &&
      eventReceiptCode(r.targetKeys[2]) &&
      r.pending === false &&
      r.outcome === undefined
    )
      issued.set(JSON.stringify([r.job, r.deliverableId, r.targetKeys[1]]), {
        at: r.at,
        local: r.cid === "local:" + r.key && r.key === actionReceiptKey(r.job, r.deliverableId, r.targetKeys[1]),
      });
  }
  if (!issued.size) return result;
  const seen = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    if ("notice" in row) continue;
    const { task, turn } = row;
    if (turn.kind === "user") seen.delete(task.job);
    if (turn.kind !== "deliverable" || turn.deliverable.kind !== "plugin_actions") continue;
    const previous = seen.get(task.job);
    if (previous !== undefined) {
      result.delete(previous);
      continue;
    }
    seen.set(task.job, i - 1);
    const before = rows[i - 1];
    if (
      task.owner !== me ||
      task.scope !== "self" ||
      task.bot !== activeBot.id ||
      !before ||
      !("turn" in before) ||
      before.task !== task ||
      before.turn.kind !== "assistant" ||
      before.turn.streaming ||
      before.turn.citations.length
    )
      continue;
    const message = publicationReminder(before.turn.text);
    if (!message) continue;
    const preview = previewDeliverable(turn.deliverable);
    if (preview.kind !== "plugin_actions" || preview.actions.length !== 1) continue;
    const action = preview.actions[0];
    if (action?.app !== "events" || action.command !== "create") continue;
    const receipt = issued.get(JSON.stringify([task.job, turn.deliverable.id, action.id]));
    if (receipt && (receipt.local || receipt.at >= Math.max(turn.deliverable.createdAt, before.turn.at)))
      result.set(i - 1, { key: before.key, ...message });
  }
  return result;
}
