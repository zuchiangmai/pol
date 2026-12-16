import { recapArticles, recapSource } from "@pol/app-kit";
import { selectedDraft } from "./chat.ts";
import { handoffTurns } from "./handoffs.ts";
import type { LearningAction } from "./learning-types.ts";
import type { DemosDraftRef, DemosSnapshot, DemosTaskDetail } from "./model.ts";
import { canReceiveInPost, verifiedArticle } from "./recap-delivery.ts";

type SourceAction = "example" | "exclude" | "include";
type WritingRequest = { type: SourceAction; title?: string } | "ambiguous";

const forms: readonly [SourceAction, RegExp][] = [
  [
    "example",
    /^(?:把|将|將|用)?\s*(.+?)\s*(?:作为|作為|当作|当成|设为|用作|當作|當成|設為)\s*(?:写作|寫作|写法|寫法)?(?:示范|示範|范例|範例|样本|樣本|示例|参考|參考)$/u,
  ],
  ["example", /^(?:use|mark|set) (.+?) as (?:(?:a|an|my|the) )?(?:writing |style )?(?:example|sample|reference|model)$/iu],
  ["exclude", /^(.+?)[,，]?\s*(?:不要|别|別|不用)(?:再)?(?:学习|學習|参考|參考|学|學)(?:写法|寫法)?$/u],
  ["exclude", /^(?:排除|(?:不要|别|別|不用)(?:再)?(?:学习|學習|参考|參考|学|學))\s*(.+)$/u],
  ["exclude", /^(?:exclude|(?:don['’]t|do not) learn from) (.+?)(?: from (?:writing examples|learning))?$/iu],
  ["include", /^(?:不再排除|取消排除|恢复学习|恢復學習|重新参考|重新參考)\s*(.+)$/u],
  ["include", /^(?:include|stop excluding|resume learning from) (.+?)(?: again)?$/iu],
];

function commandText(raw: string) {
  return raw
    .trim()
    .replace(/^(?:请(?:你)?|請(?:你)?|麻烦你|please\s+)\s*/iu, "")
    .replace(/[。.!！]$/u, "");
}

export function eventDraftRequest(message: string): boolean | undefined {
  const text = commandText(message);
  if (
    /^(?:(?:开启|開啟|打开|打開|启用|啟用|恢复|恢復)活[动動]自[动動]成稿|(?:enable|resume|start|turn on) automatic event drafts)$/iu.test(
      text,
    )
  )
    return true;
  if (/^(?:(?:暂停|暫停|停止|关闭|關閉|停用)活[动動]自[动動]成稿|(?:pause|disable|stop|turn off) automatic event drafts)$/iu.test(text))
    return false;
}

export function writingRequest(raw: string): WritingRequest | undefined {
  if (raw.length > 512) return;
  const text = commandText(raw);
  for (const [type, pattern] of forms) {
    const target = pattern.exec(text)?.[1]?.trim();
    if (!target) continue;
    if (/^(?:这篇|這篇|这份|這份)(?:稿件?|文章|草稿)?$|^this(?: (?:draft|article|post|piece))?$/iu.test(target)) return { type };
    const title = /^(?:《([^《》]+)》|“([^“”]+)”|"([^"]+)")$/u.exec(target)?.slice(1).find(Boolean)?.trim();
    if (title) return { type, title };
    if (/^[《“"]|^(?:这篇|這篇|这份|這份|this (?:draft|article|post|piece)\b)/iu.test(target)) return "ambiguous";
  }
}

function delegated(task: DemosTaskDetail) {
  return [...handoffTurns(task).values()].some((turn) => turn.direction === "incoming");
}

export function privateWritingChat(snap: DemosSnapshot): boolean {
  const active = snap.active;
  return Boolean(
    snap.me &&
      snap.city &&
      snap.canManageCity &&
      !snap.cityClosed &&
      snap.scope === "self" &&
      snap.activeBot.scope === "self" &&
      (!active ||
        (active.owner === snap.me && active.bot === snap.activeBot.id && active.scope === "self" && !active.tainted && !delegated(active))),
  );
}

export function writingSelection(snap: DemosSnapshot, request: WritingRequest, ref?: DemosDraftRef | null): LearningAction | undefined {
  const view = snap.learning;
  const active = snap.active;
  if (request === "ambiguous" || !privateWritingChat(snap) || !view?.enabled || view.bot !== snap.activeBot.id) return;
  const targets = view.sources.filter((item) => (request.title ? item.title === request.title : item.job === ref?.job));
  const source = targets[0];
  if (!source?.available || targets.length !== 1 || (view.current && !source.linked) || (ref && ref.job !== source.job)) return;
  const task = snap.libraryTasks.find((item) => item.job === source.job);
  if (
    !task?.postDraftId ||
    task.bot !== view.bot ||
    delegated(task) ||
    !canReceiveInPost(snap, task) ||
    !verifiedArticle(task) ||
    (ref && selectedDraft(active, task, ref)?.kind !== "post_article")
  )
    return;
  if (ref && task.deliverables.length > 1) {
    const recap = recapSource(task.events.findLast((e) => e.kind === "routine")?.data ?? "");
    const edition = recap && recapArticles(task.deliverables, recap)?.find((item) => item.deliverableId === ref.deliverableId);
    if (!edition || !task.postDraftId.endsWith(`-${edition.lang}`)) return;
  }
  return {
    type: request.type,
    job: task.job,
    bot: view.bot,
    revision: view.revision,
    draft: { id: task.postDraftId, ...(request.title && { title: request.title }) },
  };
}
