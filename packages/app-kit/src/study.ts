import { hashCommandInput } from "./commands.ts";
import { type Infer, s } from "./schema.ts";

export const WRITING_RULES = ["question", "example", "idea", "headings", "short-paragraphs", "quotes"] as const;
export type WritingRule = (typeof WRITING_RULES)[number];

const rule = s.oneOf(...WRITING_RULES);
const rules = s.array(rule, WRITING_RULES.length);
const jobs = s.array(s.text(200), 50);
const area = s.object({
  id: s.string(24),
  title: s.string(80),
  brief: s.string(600),
  jobs,
  excluded: jobs,
  examples: jobs,
  ignored: s.array(s.text(64), 128),
  rules,
  disabled: s.optional(rules),
  previous: s.optional(rules),
  previousDisabled: s.optional(rules),
});
export const studyBookSchema = s.object({ revision: s.string(32), enabled: s.boolean(), current: s.string(24), areas: s.array(area, 25) });
export type StudyBook = Infer<typeof studyBookSchema>;
const evidence = s.object({
  job: s.text(200),
  event: s.text(64),
  draftId: s.text(64),
  version: s.text(64),
  changed: rules,
  example: rules,
});
export type StudyEvidence = Infer<typeof evidence>;
export const studyStateSchema = s.object({ book: studyBookSchema, evidence: s.array(evidence, 250) });
export type StudyState = Infer<typeof studyStateSchema>;
const lesson = s.object({ area: s.string(24), rule, example: s.boolean(), jobs, id: s.text(64) });
export type StudyLesson = Infer<typeof lesson>;
export const studyLessonsSchema = s.array(lesson, 150);
export const writingOpening = (value: WritingRule) => value === "idea" || value === "question" || value === "example";

export function studyLessons(area: StudyBook["areas"][number], samples: readonly StudyEvidence[], explicitOpening = false): StudyLesson[] {
  const result: StudyLesson[] = [];
  const fixed = explicitOpening || area.rules.some(writingOpening);
  for (const rule of WRITING_RULES) {
    if (area.rules.includes(rule) || area.disabled?.includes(rule) || (writingOpening(rule) && fixed)) continue;
    const demonstrations: StudyEvidence[] = [];
    const edits: StudyEvidence[] = [];
    for (const sample of samples) {
      if (area.excluded.includes(sample.job) || (area.id && !area.jobs.includes(sample.job))) continue;
      if (area.examples.includes(sample.job) && sample.example.includes(rule)) demonstrations.push(sample);
      if (sample.changed.includes(rule) && !edits.some((s) => s.event === sample.event || s.draftId === sample.draftId)) edits.push(sample);
    }
    const example = demonstrations.length > 0;
    if (!example && edits.length < 2) continue;
    const sources = (example ? demonstrations : edits).slice(-50);
    const id = hashCommandInput({ rule, versions: sources.map((s) => s.version).sort() });
    if (!area.ignored.includes(id)) result.push({ id, area: area.id, rule, example, jobs: sources.map((s) => s.job) });
  }
  const choices = result.filter((item) => writingOpening(item.rule));
  if (choices.length <= 1) return result;
  const examples = choices.filter((item) => item.example);
  return result.filter((item) => !writingOpening(item.rule) || (examples.length === 1 && item.example));
}
