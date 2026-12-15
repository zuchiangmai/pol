import { recapArticles, recapSource } from "@pol/app-kit";
import { type DemosSnapshot, type DemosTaskDetail, isPlainRecord, parseBodyJson, resolveBotConnectedPlugins } from "./model.ts";

export function childDrafts(task: DemosTaskDetail): ReadonlySet<string> {
  const jobs = new Set<string>();
  for (const event of task.events) {
    if (event.kind !== "tool_result") continue;
    const data = parseBodyJson(event.data);
    if (data?.tool !== "event_materials" || !isPlainRecord(data.result) || !isPlainRecord(data.result.draft)) continue;
    const child = data.result.draft.job;
    if (typeof child === "string" && child && child !== task.job) jobs.add(child);
  }
  return jobs;
}

export function canReceiveInPost(view: DemosSnapshot, task: DemosTaskDetail): boolean {
  const bot = view.bots.find((b) => b.id === task.bot);
  return Boolean(
    view.canManageCity &&
      task.owner === view.me &&
      task.scope === "self" &&
      bot &&
      resolveBotConnectedPlugins(bot, view.plugins, view.disabledPlugins).includes("post"),
  );
}

export function verifiedArticle(task: DemosTaskDetail): boolean {
  if (task.state !== "done" || task.tainted) return false;
  const trigger = task.events.findLast((e) => e.kind === "routine");
  const done = task.events.findLast((e) => e.kind === "done");
  if (
    !trigger ||
    !done ||
    trigger.seq >= done.seq ||
    parseBodyJson(trigger.data)?.manual !== true ||
    parseBodyJson(done.data)?.verified !== true
  )
    return false;
  const source = recapSource(trigger.data);
  return Boolean(source && recapArticles(task.deliverables, source));
}
