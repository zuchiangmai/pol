import { expect, test } from "vitest";
import type { DemosTaskDetail } from "../src/model.ts";
import { analyzeWriting } from "../src/writing-lessons.ts";

const city = "did:zu:city";
const event = `${city}~event`;
const recording = `${city}~take`;
const source = { id: "ab".repeat(16), event, from: [recording], pictures: [], transcript: "captions", reviewOnly: true };
const id = "recap-30f63a2228e1580a5e0d6a4160b963c9-en";
const title = "Clocks and daylight";
const lead = "The session took place on 3 June.";
const first = "A clock on a north-facing wall gets little light through the day.";
const second = "A different sensor on the roof sees the sun from dawn to dusk.";
const paragraph = (text: string) => ({ kind: "paragraph", text });
const body = [paragraph(`${first} ${second}`)];
const blocks = (...parts: readonly object[]) => parts.map((part, i) => ({ id: `block-${i}`, ...part }));
const article = (lang: string, introduction = lead, parts: readonly object[] = body) => ({
  id: `story-${lang}`,
  kind: "post_article" as const,
  title,
  summary: "Summary",
  createdAt: 10,
  body: JSON.stringify({ edition: "story", lang, lead: introduction, blocks: parts }),
  blobs: [],
});
const routine = (recap: object, manual = true) => ({ seq: 1, kind: "routine", at: 1, data: JSON.stringify({ manual, recap }) });
const done = { seq: 2, kind: "done", at: 10, data: JSON.stringify({ verified: true }) };
const task: DemosTaskDetail = {
  job: "first",
  bot: "content",
  owner: "did:zu:reviewer",
  role: "editor",
  scope: "self",
  state: "done",
  tainted: false,
  ask: "Prepare an article",
  steps: 2,
  tokens: 200,
  plan: [],
  checkpoints: [],
  events: [routine(source), done],
  deliverables: [article("en")],
  createdAt: 1,
  updatedAt: 10,
  postDraftId: id,
};
const draft = {
  id,
  format: "article",
  event,
  from: source.from,
  lang: "en",
  title,
  lead,
  blocks: blocks(...body),
  segments: [],
  targets: [],
  channel: "",
  insDark: false,
  caption: "",
  tag: "",
  pinned: false,
  updatedAt: 20,
};

test("compares the selected Post article with the verified personal handoff without retaining either text", () => {
  const edited = {
    ...draft,
    title: "Daylight",
    lead: "What makes a clock drift? The answer is light.",
    blocks: blocks(
      { kind: "image", caption: "The main idea is light." },
      { kind: "heading", text: "An experiment" },
      paragraph(first),
      paragraph(second),
      { kind: "quote", cite: "Speaker", text: "A reading is only as good as its sensor." },
    ),
  };
  const sample = analyzeWriting(task, edited, city);
  const rules = ["question", "headings", "short-paragraphs", "quotes"];
  expect(sample).toEqual({
    event,
    draftId: id,
    title: edited.title,
    version: expect.stringMatching(/^[0-9a-f]{64}$/),
    changed: rules,
    example: rules,
  });
  expect(analyzeWriting(task, { ...edited, updatedAt: 30 }, city)).toEqual(sample);
  expect(analyzeWriting(task, { ...edited, title: "Sunlight" }, city)?.version).not.toBe(sample?.version);
  expect(analyzeWriting({ ...task, deliverables: [article("en", "A new introduction.")] }, edited, city)?.version).not.toBe(
    sample?.version,
  );
});

test("unchanged examples remain opt-in, and changed facts or tiny length edits do not count as new styles", () => {
  const introduction = "What happened on 3 June?";
  const parts = [{ kind: "heading", text: "The first reading" }, ...body];
  const original = { ...task, deliverables: [article("en", introduction, parts)] };
  const unchanged = { ...draft, lead: introduction, blocks: blocks(...parts) };
  for (const final of [
    unchanged,
    {
      ...unchanged,
      lead: "What happened on 5 July?",
      title: "When?",
      blocks: blocks(parts[0] ?? {}, paragraph(`${first} ${second} Updated.`)),
    },
  ]) {
    expect(analyzeWriting(original, final, city)).toMatchObject({ changed: [], example: ["question", "headings"] });
  }
  expect(analyzeWriting(task, { ...draft, lead: "The event was on 4 June. Did you attend?" }, city)?.changed).toEqual([]);
  expect(analyzeWriting(task, { ...draft, blocks: blocks(...body, paragraph("Updated 4 June.")) }, city)?.changed).toEqual([]);
});

test.each([
  ["For example, the speaker described a clock on a wall.", "example"],
  ["The main idea is to compare sensors.", "idea"],
  ["为什么两只钟的时间不一样？讲者给出了一个例子。", "question"],
  ["讲者举了一个例子，两只钟都指向六点。", "example"],
  ["结论很简单，日照不同。", "idea"],
  ["ตัวอย่างเช่น นาฬิกาสองเรือน", "example"],
])("recognizes an explicit opening after non-prose blocks in %s", (intro, rule) => {
  const final = { ...draft, lead: "", blocks: blocks({ kind: "image" }, paragraph(intro), ...body) };
  expect(analyzeWriting(task, final, city)?.changed).toEqual([rule]);
});

test("binds the selected language to its own edition in a multilingual recap", () => {
  const zhId = `recap-${source.id}-zh-Hans`;
  const bilingual = { ...task, postDraftId: zhId, deliverables: [article("en", "How?"), article("zh", "那天是晴天。")] };
  const zh = { ...draft, id: zhId, lang: "zh-Hans", lead: "为什么会这样？" };
  expect(analyzeWriting(bilingual, zh, city)?.changed).toEqual(["question"]);
  expect(analyzeWriting(bilingual, { ...zh, lang: "en" }, city)).toBeUndefined();
  const wrong = `recap-${"cd".repeat(16)}-zh-Hans`;
  expect(analyzeWriting({ ...bilingual, postDraftId: wrong }, { ...zh, id: wrong }, city)).toBeUndefined();
});

test("requires the matching owner, city, event, handoff id, language and source recording", () => {
  expect(analyzeWriting(task, draft, "did:zu:other")).toBeUndefined();
  const revised = { ...source, from: ["replacement"], replacement: { original: recording, offsetMs: 500 } };
  expect(analyzeWriting({ ...task, events: [routine(revised), done] }, { ...draft, from: revised.from }, city)).toBeDefined();
  for (const invalid of [
    { owner: "did:zu:other" },
    { postDraftId: "different" },
    { events: [routine({ ...source, from: ["different"] }), done] },
    { deliverables: [article("en"), article("en")] },
    { deliverables: [article("th")] },
    { deliverables: [] },
    { tainted: true },
    { state: "running" },
    { events: [routine(source, false), done] },
    { events: [routine(source), { ...done, data: "{}" }] },
  ])
    expect(analyzeWriting({ ...task, ...invalid }, draft, city)).toBeUndefined();
  expect(analyzeWriting({ ...task, scope: "city" }, draft, city)).toBeUndefined();
  for (const invalid of [
    { id: "different" },
    { event: "different" },
    { from: ["different"] },
    { lang: "th" },
    { format: "short" },
    { withdrawn: true },
    { blocks: [] },
    { blocks: blocks({ kind: "paragraph", text: 42 }) },
    { blocks: blocks({ kind: "heading", text: "Section" }) },
  ])
    expect(analyzeWriting(task, { ...draft, ...invalid }, city)).toBeUndefined();
  expect(analyzeWriting(task, undefined, city)).toBeUndefined();
});
