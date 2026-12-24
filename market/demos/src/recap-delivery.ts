import { automaticArticle, cityArticle, recapArticles, recapSource } from "@pol/app-kit";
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
  if (!bot || !view.canManageCity || task.owner !== view.me || task.scope !== "self") return false;
  if (task.events.some((e) => e.kind === "routine" && cityArticle(e.data)) && task.bot !== (view.mainBot || "demos")) return false;
  const granted = resolveBotConnectedPlugins(bot, view.plugins, view.disabledPlugins);
  return granted.includes("post") && granted.includes("archive");
}

export function verifiedArticle(task: DemosTaskDetail): boolean {
  if (task.state !== "done") return false;
  const trigger = task.events.findLast((e) => e.kind === "routine");
  const done = task.events.findLast((e) => e.kind === "done");
  if (
    !trigger ||
    !done ||
    trigger.seq >= done.seq ||
    (parseBodyJson(trigger.data)?.manual !== true && !automaticArticle(trigger.data) && !cityArticle(trigger.data)) ||
    parseBodyJson(done.data)?.verified !== true
  )
    return false;
  const source = recapSource(trigger.data);
  return Boolean(source && recapArticles(task.deliverables, source));
}

export function sameArticle(a: DemosTaskDetail, b: DemosTaskDetail): boolean {
  if (a === b) return true;
  return (
    a.job === b.job &&
    a.owner === b.owner &&
    a.bot === b.bot &&
    a.state === "done" &&
    b.state === "done" &&
    a.events.findLast((e) => e.kind === "done")?.seq === b.events.findLast((e) => e.kind === "done")?.seq &&
    a.deliverables.length === b.deliverables.length &&
    a.deliverables.every(
      (d, i) => d.id === b.deliverables[i]?.id && d.body === b.deliverables[i]?.body && d.title === b.deliverables[i]?.title,
    )
  );
}
