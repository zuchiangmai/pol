import { RECAP_BOT, recapDelay, recapProse } from "@pol/app-kit";
import type { AgentDeliverableKind } from "@pol/contract/svc/agent";
import { asArray, asObject } from "@pol/svc-kit";
import { eventRequest } from "./event-request.ts";
import { inputDigest } from "./inbox.ts";
import { AgentInterruption } from "./interruption.ts";
import { responsibility } from "./memory-review.ts";
import type { AgentEventRow, DeliverableBlobItem, DeliverableItem } from "./store.ts";
import { ARCHIVE_MCP_READ, ARCHIVE_READ, followsArchiveIndex, pageIsIntact } from "./tool-results.ts";

export const CITY_PUBLISH_TOOLS: ReadonlySet<string> = new Set(["publish_city_notice", "publish_city_archive"]);

export type PublicationType = "notice/post" | "arc/item";

export const DRAFT_KINDS = [
  "post_article",
  "archive_batch",
  "bulletin_notice",
  "report",
] as const satisfies readonly AgentDeliverableKind[];

export function draftKind(value: unknown) {
  return DRAFT_KINDS.find((kind) => kind === value);
}

export type Goal =
  | { readonly kind: "answer" }
  | { readonly kind: "shortlist"; readonly count: number; readonly missingOnly?: true }
  | {
      readonly kind: "draft";
      readonly count: number;
      readonly expected: (typeof DRAFT_KINDS)[number] | undefined;
      readonly illustrated: boolean;
      readonly sourced: boolean;
    }
  | { readonly kind: "publish"; readonly target?: PublicationType };

export interface Published {
  readonly published: true;
  readonly type: PublicationType;
  readonly key: string;
  readonly cid: string;
}

export type Verdict =
  | { readonly ok: true; readonly references: readonly string[] }
  | { readonly ok: false; readonly reason: string; readonly pending?: true; readonly missingDrafts?: true };

export function declaredGoal(input: Record<string, unknown>, current: Goal): Goal {
  const { kind, count, expected, illustrated, sourced, target, ...extra } = input;
  if (Object.keys(extra).length || (current.kind !== "answer" && current.kind !== kind)) {
    throw new Error("Use the current task's delivery kind and fields.");
  }
  if (kind === "publish") {
    if (
      current.kind !== "publish" ||
      (target !== "notice/post" && target !== "arc/item") ||
      (current.target && current.target !== target)
    ) {
      throw new Error("Only the requested publication destination can be declared.");
    }
    if ([count, expected, illustrated, sourced].some((field) => field !== undefined))
      throw new Error("Publication requires only a target.");
    return { kind, target };
  }
  if (
    target !== undefined ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    ("count" in current && count < current.count)
  ) {
    throw new Error("Declare the full requested number of items.");
  }
  if (kind === "shortlist" && expected === undefined && illustrated === undefined && sourced === undefined)
    return { kind, count, ...(current.kind === "shortlist" && current.missingOnly ? { missingOnly: true } : {}) };
  const prior = current.kind === "draft" ? current : undefined;
  const format = draftKind(expected);
  if (
    kind !== "draft" ||
    !format ||
    (prior?.expected && prior.expected !== format) ||
    (illustrated !== undefined && typeof illustrated !== "boolean") ||
    (sourced !== undefined && typeof sourced !== "boolean") ||
    (prior?.illustrated && illustrated === false) ||
    (prior?.sourced && sourced === false)
  )
    throw new Error("Keep the requested draft format, illustrations and source requirements.");
  return {
    kind,
    count,
    expected: format,
    illustrated: illustrated ?? prior?.illustrated ?? false,
    sourced: sourced ?? prior?.sourced ?? false,
  };
}

function quantity(raw: string): number {
  if (/^\d+$/.test(raw)) return Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Number(raw)));
  const english = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"].indexOf(raw);
  if (english >= 0) return english + 1;
  let total = 0;
  let digit = 0;
  for (const char of raw.replaceAll("两", "二")) {
    const unit = char === "十" ? 10 : char === "百" ? 100 : char === "千" ? 1000 : 0;
    if (unit) {
      total += (digit || 1) * unit;
      digit = 0;
    } else digit = "零一二三四五六七八九".indexOf(char);
  }
  return Math.max(1, total + digit);
}

function requestedCount(text: string, kind: "draft" | "shortlist", previous: Goal): number {
  const quantities = text.matchAll(
    /(?:\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:illustrated\s+)?(articles?|drafts?|essays?|reports?|notices?|talks?|events?|candidates?|sessions?)\b|(\d+|[零一二两三四五六七八九十百千]+)\s*([篇场份个条]))/gu,
  );
  let count = 1;
  for (const match of quantities) {
    const raw = match[1] ?? match[3] ?? "";
    const noun = match[2] ?? match[4] ?? "";
    count = quantity(raw);
    if ((kind === "draft") === /^(?:article|draft|essay|report|notice|篇|份)/.test(noun)) return count;
  }
  return previous.kind === kind ? previous.count : count;
}

function describesPreference(text: string): boolean {
  const sentence = text.replace(/[。！？.!?]+$/u, "");
  if (/[。！？.!?；;\n]|[请請](?![问問])|[帮幫]我|[给給]我|替我|直接|现在|現在|马上|馬上|开始|開始/u.test(sentence)) return false;
  if (/^which\b[^,]*\b(?:default|usually|prefer)\b[^,]*$/.test(sentence)) return true;
  const standing = !/[，,]|[一二两三四五六七八九十\d][篇份]|\b(?:now|today|this|one|two|a|an)\b/u.test(sentence);
  if (standing && sentence.search(responsibility) === 0) return true;
  const at = sentence.search(/默认|预设|預設|通常|一般|偏好/u);
  if (at < 1) return false;
  const context = sentence.slice(0, at);
  if (standing && /[以今][后後]|每次/u.test(context)) return true;
  return (
    /我|要[写寫]|[时時]候?[，,]?\s*$/u.test(context) &&
    /^[^，,]{0,12}(?:什么|什麼|哪|怎么|怎麼|如何)[^，,]{0,16}$/u.test(sentence.slice(at))
  );
}

export function requestedGoal(input: string, previous: Goal = { kind: "answer" }): Goal {
  const inquiry = eventRequest(input.toLowerCase());
  const text = inquiry.withoutTitle;
  if (inquiry.missingOnly && !inquiry.draft && (previous.kind === "answer" || previous.kind === "shortlist")) {
    return { kind: "shortlist", count: requestedCount(text, "shortlist", previous), missingOnly: true };
  }
  if (/^(?:how|what|why|where|when|can i|should i|explain)\b|^(?:怎么|如何|为什么|什么是|我可以|我能否)/.test(text)) return previous;
  const review = /\b(?:do not|don['’]t|without|never) publish|for (?:my )?review\b|暂不发布|不要发布|别发布|先给我审/.test(text);
  const notice = /\b(?:notices?|bulletins?|announcements?)\b|公告|通知/.test(text);
  if (!review && /^(?:(?:can|could|would) you\s+)?(?:please\s+)?publish\b|(?:^|[，。,\s])(?:请|帮我|直接|现在|请帮我)?发布/.test(text)) {
    if (notice) return { kind: "publish", target: "notice/post" };
    if (/\barchive\b|档案/.test(text)) return { kind: "publish", target: "arc/item" };
    return { kind: "publish" };
  }
  if (
    notice &&
    /(?:只|仅)在(?:这里|此处|对话中|聊天里)|\bonly (?:here|in (?:this|the) chat)\b/.test(text) &&
    !/(?:保存|存成|存为|存入|交付)|\b(?:save|deliver)\b/.test(text)
  )
    return previous;
  const topicQuestion =
    /^(?:请问[，,]?)?(?:现在|目前|最近|近期|今天)?有?(?:哪些|什么)(?:活动|演讲|讲座|素材|材料)(?:[的，,、]?(?:素材|材料))?(?:可以|适合|能)(?:整理|写)[成为](?:图文稿|整理稿|文章)[。?？]?$/.test(
      text.replace(/\s+/g, ""),
    );
  if (topicQuestion) return previous.kind === "answer" ? { kind: "shortlist", count: 1 } : previous;
  const shortlistOnly =
    /\b(?:shortlist only|only (?:a |the )?(?:list|shortlist|candidates)|(?:don['’]t|do not|never) (?:write|draft))\b|(?:只要|只给|只列|只挑|只选).*(?:候选|列表|清单|演讲)|(?:不必|不要|别|別|不用)[写寫]/.test(
      text,
    );
  const asksForDraft =
    /\b(?:then|and|to|,)\s+(?:write|draft|prepare|produce|create|turn)\b|(?:写成|整理成|生成|改成|写出|起草|撰写|做成|写[零一二两三四五六七八九十百千\d]+篇)/.test(
      text,
    );
  if (inquiry.slug && inquiry.inventory && !inquiry.draft && shortlistOnly && !asksForDraft && previous.kind === "answer")
    return { kind: "shortlist", count: 1 };
  if (
    (shortlistOnly || !asksForDraft) &&
    (/\b(?:list|shortlist|find)\b.*\b(?:talks|candidates|events|sessions)\b|\b(?:candidate list|shortlist only)\b/.test(text) ||
      /(?:列出|列举|挑出|找出|筛选).*(?:场|候选|活动|演讲)|(?:只要|只给|提供).*(?:候选|列表|清单)/.test(text))
  ) {
    return { kind: "shortlist", count: requestedCount(text, "shortlist", previous) };
  }
  if (!inquiry.draft && describesPreference(text)) return previous;
  const fragment =
    /(?:写|起|拟|改|想)(?:个|[一二两三四五六七八九十\d]+[个段条种版])?(?:中文|英文|[简短小]{1,2})?(?:标题|题目|导语|开场|开头|图注|摘要)|(?:只|仅)(?:写|改|拟|给|需要)[^。？！\n]{0,24}的(?:标题|导语|开场|开头|图注|摘要)|\b(?:draft|write|revise|suggest|propose)\s+(?:(?:an?|the|two|three|short|brief)\s+)*(?:titles?|headlines?|captions?|opening|introduction|leads?)\b/.test(
      text,
    );
  const fullDraft =
    /(?:写|生成|整理|起草|交付|提供|做)(?:出|成|好|完)?(?:[一二两三四五六七八九十\d]+[篇份]|完整|全文|图文稿|文章|整理稿)|\b(?:draft|write|prepare|deliver|create|produce)\s+(?:(?:a|an|the|full|two|complete|illustrated)\s+)*(?:articles?|reports?|essays?|drafts?)\b/.test(
      text,
    );
  if (previous.kind === "answer" && fragment && !fullDraft) return previous;
  const textOnly =
    /\b(?:text[ -]only|no (?:images?|illustrations?|pictures?)|without (?:any )?(?:images?|illustrations?|pictures?)|(?:don['’]t|do not) (?:illustrate|(?:add|include) (?:images?|illustrations?|pictures?)))\b|(?:不要|不需要|不必|不用|不加|无需|别|不)(?:加|生成|附上?)?(?:配图|插图|图片)|纯文字?/.test(
      text,
    );
  const prior = previous.kind === "draft" ? previous : undefined;
  const illustrated =
    !textOnly &&
    (prior?.illustrated || /\billustrated\b|\bwith (?:an? |the )?(?:images?|illustrations?|pictures?)\b|图文|整理稿|配图|插图/.test(text));
  const article = /\b(?:articles?|essays?)\b|文章|活[动動]短文|图文稿|整理稿/.test(text);
  const report = /\breports?\b|报告/.test(text);
  const sourced =
    !/\b(?:no|without) (?:sources|citations)\b|(?:不用|无需|不要|不必)(?:附|注明)?(?:出处|来源)/.test(text) &&
    (prior?.sourced || /\b(?:with sources|cite|citations|from the archive)\b|附出处|附[来來]源|注明来源|档案馆/.test(text));
  if (
    prior ||
    (/\b(?:write|prepare|create|draft|revise|turn|produce|synthesize|polish)\b/.test(text) &&
      (article || notice || report || illustrated || /\bdrafts\b/.test(text))) ||
    /\b(?:drafts? only|only (?:a |the )?drafts?)\b|(?:[写寫]|起草|整理|生成|改成|做).*(?:篇|文章|图文|整理稿|草稿|稿件|报告|公告|通知)|只要(?:一篇|一份)?(?:草稿|图文稿|整理稿)|先给我审/.test(
      text,
    ) ||
    (review && (previous.kind === "publish" || /\bdrafts?\b|草稿/.test(text)))
  ) {
    const expected = article ? "post_article" : notice ? "bulletin_notice" : report ? "report" : prior?.expected;
    return { kind: "draft", count: requestedCount(text, "draft", previous), expected, illustrated, sourced };
  }
  if (previous.kind === "shortlist") return { ...previous, count: requestedCount(text, "shortlist", previous) };
  return previous;
}

function objectFromJson(raw: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function present(text: unknown): text is string {
  return typeof text === "string" && text.trim().length > 0;
}

function hasProse(body: Record<string, unknown>): boolean {
  if (present(body.text)) return true;
  return present(body.html) && body.html.replace(/<[^>]+>/g, "").trim() !== "";
}

function inspectDraft(item: DeliverableItem, readable: (file: DeliverableBlobItem, item: DeliverableItem) => boolean) {
  const body = objectFromJson(item.body);
  if (!body) return { error: "The draft could not be opened." };
  const files = item.blobs ?? [];
  if (files.some((file) => !readable(file, item))) return { error: "A draft file is missing or unreadable." };
  let valid = false;
  const prose: string[] = [];
  switch (item.kind) {
    case "post_article": {
      const blocks = asArray(body.blocks);
      if (!blocks) valid = hasProse(body);
      for (const raw of blocks ?? []) {
        const block = asObject(raw);
        if (!block) return { error: "A draft section is unreadable." };
        if ((block.kind === "paragraph" || block.kind === "quote") && hasProse(block)) {
          if (body.edition === "story" && !recapProse(block.text)) continue;
          valid = true;
          prose.push(
            String(block.text ?? block.html)
              .trim()
              .replace(/\s+/g, " "),
          );
        }
        if (block.kind !== "image" && block.kind !== "figure") continue;
        const cid = block.cid ?? asObject(block.media)?.cid;
        const rawPath = block.mediaPath ?? block.path;
        const path = present(rawPath) ? rawPath.replace(/^\/workspace\//, "") : undefined;
        if (!files.some((file) => file.mime.startsWith("image/") && (cid ? file.cid === cid : path === file.path))) {
          return { error: "The draft refers to a missing image." };
        }
      }
      break;
    }
    case "bulletin_notice":
      valid = present(body.text);
      break;
    case "report":
      valid = present(body.markdown) || present(body.text);
      break;
    case "archive_batch": {
      const items = asArray(body.items) ?? [];
      valid =
        items.length > 0 &&
        items.every((raw) => {
          const row = asObject(raw);
          return row && present(row.title) && (present(row.url) || present(row.text));
        });
      break;
    }
    case "plugin_actions":
      valid = !!asArray(body.actions)?.length;
      break;
  }
  if (!valid) return { error: "The draft has no readable content." };
  const content = prose.length > 0 ? prose : (body.text ?? body.markdown ?? body.html ?? body);
  return { digest: inputDigest({ kind: item.kind, content }), illustrated: files.some((file) => file.mime.startsWith("image/")) };
}

function sourceEvidence(result: Record<string, unknown>, sources: Map<string, string[]>) {
  const data = asObject(result.data) ?? result;
  if (result.ok === false) return false;
  const rows = asArray(data.records) ?? asArray(data.items) ?? (data.found === true || present(data.ref) ? [data] : undefined);
  if (!rows) return false;
  for (const raw of rows) {
    const row = asObject(raw);
    if (!row || row.pending === true || row.state === "hide" || row.state === "drop") continue;
    const ref = present(row.ref)
      ? row.ref
      : present(row.by) && present(row.type) && present(row.key)
        ? [row.by, row.type, row.key].join("/")
        : "";
    if (!ref) continue;
    const body = asObject(row.body);
    const labels = [ref, row.cid, row.title, body?.title, body?.url].filter(present);
    if (labels.length > 1 || !sources.has(ref)) sources.set(ref, labels);
  }
  return data.nextCursor == null && data.hasMore !== true && pageIsIntact(result);
}

function mentions(text: string, label: string): boolean {
  for (let pos = text.indexOf(label); pos !== -1; pos = text.indexOf(label, pos + 1)) {
    const start = text.slice(Math.max(0, pos - 1), pos + 1);
    const end = text.slice(pos + label.length - 1, pos + label.length + 1);
    if (!/[\w-]{2}/.test(start) && !/[\w-]{2}/.test(end)) return true;
  }
  return false;
}

function matchingSources(sources: Map<string, string[]>, text: string) {
  const unique = new Map<string, string | undefined>();
  for (const [ref, labels] of sources) {
    for (const label of new Set(labels)) unique.set(label, unique.has(label) ? undefined : ref);
  }
  return [...sources].filter(([ref, labels]) => labels.some((label) => unique.get(label) === ref && mentions(text, label)));
}

function resolvedEventSchedule(events: readonly AgentEventRow[]): boolean {
  let request: { callId: string; schedule: string; decision: "pause" | "pending" | "approve" | "decline" } | undefined;
  let decided = false;
  for (const event of events) {
    if (event.kind === "deliverable") return false;
    if (event.kind !== "approval_req" && event.kind !== "approval_res" && event.kind !== "tool_call" && event.kind !== "tool_result")
      continue;
    const data = objectFromJson(event.data);
    if (!data || !present(data.tool)) continue;
    if (["declare_goal", "deliver_draft", "synthesize_deck_article", "handoff_to_bot", "propose_draft"].includes(data.tool)) return false;
    if (data.tool !== "routine_save" || !present(data.callId)) continue;
    if (event.kind === "approval_req" || event.kind === "tool_call") {
      const args = present(data.input) ? objectFromJson(data.input) : asObject(data.input);
      if (!args || !present(args.schedule) || recapDelay(args.schedule.trim()) === undefined) return false;
      if (event.kind === "tool_call" && args.enabled !== false) continue;
      request = { callId: data.callId, schedule: args.schedule.trim(), decision: args.enabled === false ? "pause" : "pending" };
      decided = false;
    } else if (event.kind === "approval_res" && data.callId === request?.callId && typeof data.allow === "boolean") {
      request.decision = data.allow ? "approve" : "decline";
    } else if (event.kind === "tool_result" && data.callId === request?.callId) {
      const result = asObject(data.result);
      const saved = asObject(result?.routine);
      if (request.decision === "decline") decided = result?.denied === true;
      else if (request.decision === "pause")
        decided = result?.ok === true && (result.enabled === false || (saved?.bot === RECAP_BOT && saved.enabled === false));
      else
        decided =
          request.decision === "approve" &&
          result?.ok === true &&
          saved?.bot === RECAP_BOT &&
          saved.enabled === true &&
          saved.schedule === request.schedule;
    }
  }
  return decided;
}

export function verifyDelivery(input: {
  readonly goal: Goal;
  readonly text: string;
  readonly events: readonly AgentEventRow[];
  readonly deliverables: readonly DeliverableItem[];
  readonly returned?: readonly DeliverableItem[];
  readonly readable: (file: DeliverableBlobItem, item: DeliverableItem) => boolean;
  readonly published: readonly Published[];
  readonly pending: boolean;
}): Verdict {
  const { goal, text, events, deliverables, readable, published } = input;
  if (input.pending) return { ok: false, pending: true, reason: "Check the previous publication before continuing." };
  if (!present(text)) return { ok: false, reason: "No final answer was delivered." };
  const ids = new Set<string>();
  const sources = new Map<string, string[]>();
  const archiveCalls = new Map<string, { input: Record<string, unknown>; read: string; tool: string }>();
  const cursors = new Map<string, string>();
  let searched = false;
  let attemptedPublication = false;
  const failures = new Map<string, string>();
  const missing = (reason: string, ...tools: string[]): Extract<Verdict, { ok: false }> => {
    const hint = tools.map((tool) => failures.get(tool)).find(Boolean);
    return { ok: false, reason: hint ? `${reason} ${hint}` : reason };
  };
  for (const event of events) {
    if (event.kind !== "deliverable" && event.kind !== "tool_result" && event.kind !== "tool_call") continue;
    const data = objectFromJson(event.data);
    if (!data) continue;
    if (event.kind === "deliverable" && present(data.id)) ids.add(data.id);
    if (event.kind === "tool_call" && present(data.tool) && present(data.callId)) {
      const input = asObject(data.input);
      const read =
        data.tool === "bash" && present(input?.command) ? ARCHIVE_READ.exec(input.command)?.[1] : ARCHIVE_MCP_READ.exec(data.tool)?.[1];
      if (read && input) {
        archiveCalls.set(data.callId, { input, read, tool: data.tool });
        if (read !== "readRange") searched = false;
      }
    }
    if (event.kind !== "tool_result") continue;
    if (present(data.tool) && CITY_PUBLISH_TOOLS.has(data.tool)) attemptedPublication = true;
    const result = asObject(data.result);
    if (present(data.tool)) {
      if (result?.blocked || result?.denied) failures.set(data.tool, "Check access to the requested material before continuing.");
      else if (result?.error)
        failures.set(
          data.tool,
          present(result.interruption) && present(result.error) ? result.error : new AgentInterruption("tool").message,
        );
      else failures.delete(data.tool);
    }
    if (goal.kind !== "shortlist" && !(goal.kind === "draft" && goal.sourced)) continue;
    if (!result || result.error || result.blocked) continue;
    if (data.tool === "event_materials") {
      const items = asArray(result.items);
      if (!items) continue;
      const eligible = items.filter((item) => {
        const row = asObject(item);
        return row?.ready === true && row.article === "missing" && present(row.session);
      });
      const missing = goal.kind === "shortlist" && goal.missingOnly;
      searched = sourceEvidence({ ...result, items: missing ? eligible : items }, sources) && (!missing || result.missingOnly === true);
      continue;
    }
    if (goal.kind === "shortlist" && goal.missingOnly) continue;
    if (data.tool === "get_record") sourceEvidence(result, sources);
    if (data.tool === "search_records") searched = sourceEvidence(result, sources);
    if (present(data.callId) && present(result.output)) {
      const call = archiveCalls.get(data.callId);
      if (!call || call.tool !== data.tool) continue;
      archiveCalls.delete(data.callId);
      const output = objectFromJson(result.output);
      if (output?.ok !== true) continue;
      const complete = sourceEvidence(output, sources);
      if (call.read === "index") searched = followsArchiveIndex(call.input, output, cursors) && complete;
      else if (call.read !== "readRange") searched = complete;
    }
  }
  if (goal.kind === "publish" || (goal.kind === "answer" && attemptedPublication)) {
    const confirmed = published.filter((item) => goal.kind !== "publish" || !goal.target || item.type === goal.target);
    if (!confirmed.length) return { ok: false, reason: "Publication was not confirmed. Check the destination before trying again." };
    return { ok: true, references: confirmed.map((item) => item.cid) };
  }
  if (goal.kind === "answer" && failures.has("declare_goal")) {
    return missing("The requested delivery could not be confirmed.", "declare_goal");
  }
  const distinct = new Map<string, string>();
  const delivered = deliverables.filter((item) => ids.has(item.id));
  for (const item of [...delivered, ...(input.returned ?? [])]) {
    const draft = inspectDraft(item, readable);
    if (draft.error !== undefined) return { ok: false, reason: draft.error };
    if (goal.kind === "draft") {
      if (goal.expected && item.kind !== goal.expected) continue;
      if (item.kind === "plugin_actions") continue;
      if (goal.illustrated && !draft.illustrated) return missing("An illustrated draft is missing its image.", "draw_illustration");
      if (goal.sourced && matchingSources(sources, item.body).length === 0) {
        return missing("A draft is missing its source reference.", "get_record", "search_records");
      }
    }
    distinct.set(draft.digest, item.id);
  }
  if (goal.kind === "draft" && distinct.size < goal.count) {
    if (
      !distinct.size &&
      !attemptedPublication &&
      goal.count <= 2 &&
      (!goal.expected || goal.expected === "post_article") &&
      resolvedEventSchedule(events)
    )
      return { ok: true, references: [] };
    const result = missing(
      "The requested drafts have not all been delivered.",
      "deliver_draft",
      "synthesize_deck_article",
      "transcribe_audio",
      "draw_illustration",
    );
    return { ...result, missingDrafts: true };
  }
  if (goal.kind === "shortlist") {
    const matches = matchingSources(sources, text);
    const explained =
      sources.size === 0
        ? /\b(?:no matching|no results|none found|didn['’]t find any)\b|没有|未找到|未发现|无符合/i.test(text)
        : /\b(?:only|fewer|less than)\b|不足|只有|仅有|仅找到/i.test(text);
    if (matches.length < goal.count && !(searched && matches.length === sources.size && explained)) {
      return missing("The requested list is missing verifiable sources.", "event_materials", "get_record", "search_records");
    }
    return { ok: true, references: matches.map(([ref]) => ref) };
  }
  return { ok: true, references: [...distinct.values()] };
}
