import { stillTranslates, TAPE_FILE_TYPE, type TakeBody, type TranscriptFile, type TranslationFile, translationBytes } from "@pol/app-kit";
import type { ArchiveFiles } from "./files.ts";
import { sha256 } from "./sha.ts";

export function transcriptStamp(body: TakeBody): string {
  return sha256(
    JSON.stringify([
      body.start,
      body.end,
      body.parts?.map((p) => [p.n, p.file, p.t0, p.dur]),
      body.text?.file,
      body.speakers?.map((s) => [s.sp, s.name]),
      body.translations?.map((tr) => [tr.lang, tr.file]),
    ]),
  );
}

export function transcriptChanges(previous: TranscriptFile, current: TranscriptFile) {
  const lines = new Map<number, { t: number; before: string; after: string }>();
  for (const line of previous.segs) lines.set(line.t, { t: line.t, before: line.text, after: "" });
  for (const line of current.segs) {
    const old = lines.get(line.t);
    if (old) old.after = line.text;
    else lines.set(line.t, { t: line.t, before: "", after: line.text });
  }
  return [...lines.values()].filter((line) => line.before !== line.after).sort((a, b) => a.t - b.t);
}

export async function matchingTranslations(input: {
  readonly body: TakeBody;
  readonly before: TranscriptFile;
  readonly after: TranscriptFile;
  readonly files: ArchiveFiles;
  readonly translations: Map<string, TranslationFile>;
}): Promise<TakeBody["translations"]> {
  const { body, before, after, files, translations } = input;
  if (!body.translations?.length) return;
  const original = new Map(before.segs.map((line) => [line.t, line.text]));
  const revised = new Map(after.segs.map((line) => [line.t, line.text]));
  const result = [];
  for (const entry of body.translations) {
    const file = translations.get(entry.file);
    if (!file) throw new Error("Couldn’t open the previous transcript. Try again.");
    const segs = file.segs.filter((tr) => {
      const sentence = original.get(tr.t);
      return sentence && sentence === revised.get(tr.t) && stillTranslates(tr.of, sentence);
    });
    if (!segs.length) continue;
    if (segs.length === file.segs.length) {
      result.push(entry);
      continue;
    }
    const next = { lang: file.lang, segs };
    const kept = await files.keep(translationBytes(next), TAPE_FILE_TYPE);
    translations.set(kept.cid, next);
    result.push({ lang: entry.lang, file: kept.cid, size: kept.size, blob: kept.blob });
  }
  return result.length ? result : undefined;
}
