import type { TranscriptSeg } from "@pol/app-kit";

/** A captions file read as a transcript: its sentences, and the speakers named in it by their `sp`. */
export interface ReadCaptions {
  readonly segs: readonly TranscriptSeg[];
  readonly speakers: readonly { readonly sp: string; readonly name: string }[];
}

const MOST_CUES = 20_000;
const MOST_SPEAKERS = 200;
const NAME_MAX = 40;
const TEXT_MAX = 4000;
const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const CUE = new RegExp(`^\\s*${TIME.source}\\s*-->\\s*${TIME.source}`);
const VOICE = /^<v(?:\.[^\s>]*)?\s+([^>]+)>/;
const NAMED = /^([^\s:：][^:：]{0,39}?)\s*[:：]\s+(\S[\s\S]*)$/;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', apos: "'" };

const ms = (m: RegExpExecArray, at: number): number =>
  Number(m[at] ?? 0) * 3_600_000 + Number(m[at + 1]) * 60_000 + Number(m[at + 2]) * 1000 + Number((m[at + 3] ?? "0").padEnd(3, "0"));

const plain = (text: string): string =>
  text
    .replace(/<[^>]*>/g, "")
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/&(amp|lt|gt|nbsp|quot|apos);/g, (_, x: string) => ENTITIES[x] ?? "")
    .replace(/\s+/g, " ")
    .trim();

const nameLike = (name: string): boolean => /^\p{L}/u.test(name) && name.split(/\s+/).length <= 4 && !/[!?。！？,，;；]/.test(name);

/**
 * The cues of an SRT or WebVTT file as a transcript, in order of time: a cue's start and length, and its words without
 * markup. A leading `Name:` (or a WebVTT `<v Name>`) names who speaks, and a cue that names no one keeps the speaker
 * before it; speakers are numbered "1", "2", … as they first speak. Undefined when the file has no timed cue.
 */
export function readCaptions(file: string): ReadCaptions | undefined {
  const blocks = file
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/);
  const names = new Map<string, string>();
  const segs: TranscriptSeg[] = [];
  let sp = "";
  for (const block of blocks) {
    if (segs.length >= MOST_CUES) break;
    const lines = block.split("\n");
    const at = lines.findIndex((x) => CUE.test(x));
    if (at < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0]?.trim() ?? "")) continue;
    const m = CUE.exec(lines[at] as string) as RegExpExecArray;
    const t = ms(m, 1);
    const end = ms(m, 5);
    const raw = lines
      .slice(at + 1)
      .join(" ")
      .trim();
    let who = "";
    const voice = VOICE.exec(raw);
    if (voice) who = plain(voice[1] as string);
    let text = plain(raw);
    const named = NAMED.exec(text);
    if (named && nameLike((named[1] as string).trim())) {
      who = (named[1] as string).trim();
      text = (named[2] as string).trim();
    }
    if (who !== "") {
      const name = who.slice(0, NAME_MAX);
      const known = names.get(name);
      if (known !== undefined) sp = known;
      else if (names.size < MOST_SPEAKERS) {
        sp = String(names.size + 1);
        names.set(name, sp);
      }
    }
    if (text === "") continue;
    segs.push({ t, d: Math.max(0, end - t), sp, text: text.slice(0, TEXT_MAX) });
  }
  if (segs.length === 0) return undefined;
  segs.sort((a, b) => a.t - b.t);
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1] as TranscriptSeg;
    const cur = segs[i] as TranscriptSeg;
    if (cur.t <= prev.t) segs[i] = { ...cur, t: prev.t + 1 };
  }
  return { segs, speakers: [...names].map(([name, code]) => ({ sp: code, name })) };
}
