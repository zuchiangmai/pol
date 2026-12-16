import { automaticArticle, recapSource } from "@pol/app-kit";
import { isGardenSite } from "./garden.ts";
import { type DemosDraftRef, type DemosTaskDetail, parseBodyJson } from "./model.ts";
import { childDrafts } from "./recap-delivery.ts";
import { type DemosHomeTurn, projectHomeTurns } from "./turns.ts";

interface ChatRow {
  readonly key: string;
  readonly task: DemosTaskDetail;
  readonly turn: DemosHomeTurn;
  readonly order: number;
}

export function inChat(task: DemosTaskDetail): boolean | undefined {
  if (task.summaryOnly) return false;
  for (const event of task.events) {
    if (
      event.kind === "routine" &&
      task.scope === "self" &&
      (parseBodyJson(event.data)?.manual === true || automaticArticle(event.data)) &&
      recapSource(event.data)
    )
      return true;
    if (event.kind !== "user") continue;
    const mine = parseBodyJson(event.data)?.inChat;
    if (typeof mine === "boolean") return mine;
  }
  if (task.scope === "self" && task.owner && childDrafts(task).size > 0) return true;
}

export function selectedDraft(active: DemosTaskDetail | undefined, source: DemosTaskDetail | undefined, ref: DemosDraftRef) {
  if (
    !active ||
    !source ||
    active.state !== "done" ||
    source.state !== "done" ||
    active.tainted ||
    source.tainted ||
    active.scope !== source.scope ||
    active.bot !== source.bot ||
    active.owner !== source.owner ||
    source.job !== ref.job ||
    inChat(active) !== true ||
    inChat(source) !== true
  )
    return;
  return source.deliverables.find((item) => item.id === ref.deliverableId && (item.kind === "post_article" || isGardenSite(item)));
}

export function projectChat(active: DemosTaskDetail | undefined, tasks: readonly DemosTaskDetail[]) {
  const rows: ChatRow[] = [];
  if (!active || inChat(active) === false) return { turns: [], rows };
  const turns = projectHomeTurns(active);
  const history = tasks.filter(
    (task) =>
      task.job !== active.job &&
      task.bot === active.bot &&
      task.scope === active.scope &&
      task.owner === active.owner &&
      inChat(task) === true,
  );
  const ordered = [...history, active].sort((a, b) => a.createdAt - b.createdAt);
  for (const task of ordered) {
    let order = 0;
    for (const turn of task === active ? turns : projectHomeTurns(task)) {
      if (turn.kind === "checkpoint") continue;
      order = Math.max(order, turn.at || task.createdAt);
      rows.push({ key: `${task.job}:${turn.id}`, task, turn, order });
    }
  }
  rows.sort((a, b) => a.order - b.order);
  return { turns, rows };
}
