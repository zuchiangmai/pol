import { type DemosTaskDetail, parseBodyJson } from "./model.ts";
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
    if (event.kind !== "user") continue;
    const mine = parseBodyJson(event.data)?.inChat;
    if (typeof mine === "boolean") return mine;
  }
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
