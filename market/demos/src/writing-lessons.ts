import { hashCommandInput, type Infer, recapArticles, recapProse, recapSource, s } from "@pol/app-kit";
import type { DemosTaskDetail } from "./model.ts";
import { verifiedArticle } from "./recap-delivery.ts";

export type WritingRule = "question" | "example" | "idea" | "headings" | "short-paragraphs" | "quotes";

export interface WritingSample {
  readonly event: string;
  readonly draftId: string;
  readonly title: string;
  readonly version: string;
  readonly changed: readonly WritingRule[];
  readonly example: readonly WritingRule[];
}

const Draft = s.object({
  id: s.text(64),
  format: s.oneOf("article"),
  lang: s.text(35),
  event: s.text(600),
  from: s.array(s.text(600), 60),
  withdrawn: s.optional(s.boolean()),
  title: s.optional(s.string(300)),
  lead: s.optional(s.string(2000)),
  blocks: s.array(
    s.object({
      id: s.text(64),
      kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
      text: s.optional(s.string(5000)),
      cite: s.optional(s.string(200)),
    }),
    360,
  ),
});

type Prose = {
  readonly lead?: string;
  readonly blocks: readonly Pick<Infer<typeof Draft>["blocks"][number], "kind" | "text">[];
};

function opening(text: string): WritingRule | undefined {
  if (/^[^.!?。！？\n]{2,180}[?？]/u.test(text)) return "question";
  if (
    /^(?:for (?:example|instance)\b|the speaker (?:gave|shared) an example\b|例如|比如|以.{1,30}为例|(?:讲者|演讲者|主讲人)?举了?(?:一个|个)?例子|ตัวอย่างเช่น)/iu.test(
      text,
    )
  )
    return "example";
  if (
    /^(?:the (?:main idea|key point|takeaway|conclusion) is\b|in short[, ]|先说结论|结论(?:是|很|[：:])|核心(?:观点|结论)?是|กล่าวโดยสรุป)/iu.test(
      text,
    )
  )
    return "idea";
}

function shortParagraph(text: string): boolean {
  return text.length >= 12 && text.length <= 180;
}

function style({ lead, blocks }: Prose) {
  const paragraphs = blocks
    .filter((b) => b.kind === "paragraph")
    .map((b) => recapProse(b.text))
    .filter(Boolean);
  const first = recapProse(lead) || paragraphs[0] || "";
  const rules: WritingRule[] = [];
  const start = opening(first);
  if (start) rules.push(start);
  if (blocks.some((b) => b.kind === "heading" && recapProse(b.text))) rules.push("headings");
  const short = paragraphs.filter(shortParagraph);
  if (short.length >= 2 && short.length * 2 > paragraphs.length) rules.push("short-paragraphs");
  if (blocks.some((b) => b.kind === "quote" && recapProse(b.text))) rules.push("quotes");
  return { first, paragraphs, rules };
}

function compact(text: string): string {
  return text.replace(/\s+/gu, "");
}

function splitParagraph(before: readonly string[], after: readonly string[]): boolean {
  if (after.length <= before.length) return false;
  const originals = new Set(before.map(compact));
  for (const [i, start] of after.entries()) {
    if (!shortParagraph(start)) continue;
    let joined = compact(start);
    for (const part of after.slice(i + 1)) {
      if (!shortParagraph(part)) break;
      joined += compact(part);
      if (joined.length > 8000) break;
      if (originals.has(joined)) return true;
    }
  }
  return false;
}

export function analyzeWriting(task: DemosTaskDetail, draft: unknown, city: string): WritingSample | undefined {
  if (!city || !task.owner || task.scope !== "self" || !task.postDraftId || !verifiedArticle(task)) return;
  if (!Draft.is(draft) || draft.withdrawn || draft.id !== task.postDraftId) return;
  const source = recapSource(task.events.findLast((e) => e.kind === "routine")?.data ?? "");
  if (!source || source.event !== draft.event || source.from[0] !== draft.from[0]) return;
  const articles = recapArticles(task.deliverables, source);
  const original = articles?.find((item) => item.lang === draft.lang);
  if (!articles || !original) return;
  const receipt =
    source.reviewOnly && articles.length === 1
      ? hashCommandInput({
          viewer: task.owner,
          city,
          event: source.event,
          recording: source.replacement?.original ?? source.from[0],
          lang: original.lang,
        }).slice(0, 32)
      : source.id;
  if (draft.id !== `recap-${receipt}-${original.lang}`) return;
  const before = style(original);
  const after = style(draft);
  if (!after.paragraphs.length) return;
  const changed = after.rules.filter((rule) => {
    if (rule === "short-paragraphs") return splitParagraph(before.paragraphs, after.paragraphs);
    if (before.rules.includes(rule)) return false;
    if (rule === "quotes" || rule === "headings") return true;
    return before.first.replace(/[.!?。！？]/gu, "") !== after.first.replace(/[.!?。！？]/gu, "");
  });
  const { id, title, lead, blocks } = draft;
  return {
    event: source.event,
    draftId: id,
    title: title?.trim() || original.title,
    version: hashCommandInput({ original, id, title, lead, blocks }),
    changed,
    example: after.rules,
  };
}
