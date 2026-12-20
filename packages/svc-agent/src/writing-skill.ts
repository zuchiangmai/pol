import { type RecapSource, studyLessonsSchema, studyStateSchema, type WritingRule, writingOpening } from "@pol/app-kit";
import { articleDirections, articleOpening } from "./editorial-preferences.ts";
import { editorialInstructions } from "./editorial-skills.ts";
import { canClip } from "./recap-audio.ts";
import type { AgentMemoryRow, AgentStore } from "./store.ts";

type WritingScope = Pick<AgentMemoryRow, "city" | "owner" | "bot"> & { readonly project: string };

function routineStyles(store: AgentStore, scope: WritingScope, fixedOpening: boolean) {
  const snapshot = store.studies.read(scope);
  if (snapshot.pending || !snapshot.state) return [];
  const state: unknown = JSON.parse(snapshot.state);
  const learned: unknown = JSON.parse(snapshot.learned);
  if (!studyStateSchema.is(state) || !studyLessonsSchema.is(learned) || !state.book.enabled) return [];
  const area = state.book.areas.find((a) => a.id === scope.project);
  if (!area) return [];
  const enabled = (rule: WritingRule) => !area.disabled?.includes(rule);
  const rules = area.rules.filter(enabled);
  for (const lesson of learned) {
    if (
      lesson.area !== area.id ||
      !enabled(lesson.rule) ||
      area.ignored.includes(lesson.id) ||
      lesson.jobs.some((id) => area.excluded.includes(id) || (lesson.example && !area.examples.includes(id)))
    )
      continue;
    if (writingOpening(lesson.rule) && (fixedOpening || rules.some(writingOpening))) continue;
    if (!rules.includes(lesson.rule)) rules.push(lesson.rule);
  }
  return rules;
}

export function writingDirections(store: AgentStore, scope: WritingScope, automatic: boolean, requested?: readonly string[]) {
  const { city, owner, bot } = scope;
  const choices = store.listMemories(city, owner, bot);
  const rules = automatic ? (!scope.project ? routineStyles(store, scope, !!articleOpening(choices)) : []) : requested;
  return articleDirections(choices, rules);
}

export function writingBrief(editorialRun: RecapSource, language?: string, changedMaterials?: string) {
  return (
    editorialInstructions(Boolean(editorialRun.audio), language) +
    (canClip(editorialRun)
      ? `\nFor uncertain speech, choose short windows in the original recording (0 to ${editorialRun.durationMs} ms). Use pol_transcribe_audio({startMs,endMs,clipOnly:true}) to cut a WAV in work/clips for local ffmpeg or ffprobe analysis without paying for recognition. Omit clipOnly for timestamped speech recognition of just the selected interval (up to 60 seconds). Returned times are absolute. Never retranscribe the full session. If a check fails, continue from verified evidence and put any material uncertainty in the private summary. A clip never replaces the source transcript or permits quoting across an unverified gap.`
      : "") +
    "\nThese drafts are for human review. Adding the article to Archive requires separate user approval. Never report an Archive save or publication from a draft receipt." +
    (changedMaterials
      ? `\nThe event materials changed (${changedMaterials}). Read the updated session from scratch. Rebuild the article using only its current pictures, quotations and transcript.`
      : "")
  );
}
