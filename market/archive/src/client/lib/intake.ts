import { isCameraPhotoFileLike, isImageFileLike } from "@pol/app-kit";
import { hostOf, linkParts } from "./link.ts";

export const ATTACH_MAX = 50 * 1024 * 1024;

type IntakeKind = "image" | "video" | "audio" | "file" | "link" | "text";
export type IntakeItem = {
  id: string;
  kind: IntakeKind;
  title: string;
  edited?: boolean;
  url?: string;
  site?: string;
  desc?: string;
  body?: string;
  src?: string;
  file?: File;
  note?: string;
  skip?: boolean;
  dup?: boolean;
  loading?: boolean;
  busy?: boolean;
  tr?: string;
  ask?: boolean;
  orig?: string;
};
export type Card = {
  title?: string;
  desc?: string;
  site?: string;
  src?: string;
};
export type Verdict = "" | "dest" | "ppt" | "format" | "size";
type Tally = {
  image: number;
  video: number;
  audio: number;
  file: number;
  link: number;
  text: number;
  dup: number;
  ask: number;
  add: number;
};
export type GroupKey = "ask" | "image" | "video" | "audio" | "file" | "link" | "text" | "dup";
type Group = { key: GroupKey; items: IntakeItem[] };

const TRACK = /^(utm_\w*|fbclid|gclid)$/i;
function clean(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const drop = [...u.searchParams.keys()].filter((k) => TRACK.test(k));
  if (!drop.length) return url;
  for (const k of new Set(drop)) u.searchParams.delete(k);
  return u.href;
}
function urlKey(url: string): string {
  try {
    return new URL(clean(url.trim())).href;
  } catch {
    return url.trim();
  }
}

const URL_RE = /https?:\/\/[^\s<>"'`，。；、！？「」『』《》【】（）]+/gi;
const count = (s: string, c: string) => s.split(c).length - 1;
function trimTail(u: string): string {
  let s = u;
  for (;;) {
    const last = s.slice(-1);
    if (/[.,;:!?'"*]/.test(last)) s = s.slice(0, -1);
    else if (last === ")" && count(s, "(") < count(s, ")")) s = s.slice(0, -1);
    else if (last === "]" && count(s, "[") < count(s, "]")) s = s.slice(0, -1);
    else return s;
  }
}
const isWeb = (u: string) => {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) && !!x.hostname;
  } catch {
    return false;
  }
};
const MARKS = /^[\s\d.\-*•·、:：,，;；()（）[\]#>|+]*$/;

function splitPaste(text: string): { urls: string[]; rest: string } {
  const urls: string[] = [];
  const seen = new Set<string>();
  let rest = "";
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const raw = trimTail(m[0]);
    if (!isWeb(raw)) continue;
    const start = m.index ?? 0;
    rest += `${text.slice(at, start)} `;
    at = start + raw.length;
    const url = clean(raw);
    const k = urlKey(url);
    if (seen.has(k)) continue;
    seen.add(k);
    urls.push(url);
  }
  rest += text.slice(at);
  const lines = rest
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t　]+/g, " ").trim())
    .filter((l) => !MARKS.test(l));
  return { urls, rest: lines.join("\n") };
}

const firstLine = (s: string): string => (s.split("\n")[0] ?? "").slice(0, 60);
const urlTitle = (url: string): string => linkParts({ url }).main;
export const siteOf = (url: string): string => hostOf(url);

export function addPaste(items: IntakeItem[], text: string, newId: () => string): IntakeItem[] {
  const { urls, rest } = splitPaste(text);
  const have = new Set(items.filter((i) => i.url).map((i) => urlKey(i.url || "")));
  const out = [...items];
  for (const url of urls) {
    const k = urlKey(url);
    if (have.has(k)) continue;
    have.add(k);
    out.push({
      id: newId(),
      kind: "link",
      title: urlTitle(url),
      url,
      loading: true,
    });
  }
  if (rest && !items.some((i) => i.kind === "text" && i.body === rest))
    out.push({ id: newId(), kind: "text", title: firstLine(rest), body: rest });
  return out;
}

const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime", "video/x-m4v"]);
const AUDIO_EXT_MAP: Readonly<Record<string, string>> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
};
const AUDIO_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/aac",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/ogg",
  "audio/opus",
  "audio/webm",
  "audio/flac",
]);

export function audioType(f: { readonly type: string; readonly name: string }): string {
  const t = (f.type.split(";")[0] ?? "").trim().toLowerCase();
  if (AUDIO_TYPES.has(t)) {
    if (t === "audio/mp3") return "audio/mpeg";
    if (t === "audio/x-m4a" || t === "audio/m4a") return "audio/mp4";
    if (t === "audio/wave" || t === "audio/x-wav") return "audio/wav";
    if (t === "audio/opus") return "audio/ogg";
    return t;
  }
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
  return AUDIO_EXT_MAP[ext] ?? "";
}

const isAudioLike = (f: { readonly type: string; readonly name: string }): boolean =>
  audioType(f) !== "" || /^audio\//i.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|opus|flac|wma|aiff)$/i.test(f.name);

export function videoType(f: { readonly type: string; readonly name: string }): string {
  const t = (f.type.split(";")[0] ?? "").trim().toLowerCase();
  if (VIDEO_TYPES.has(t)) return t === "video/x-m4v" ? "video/mp4" : t;
  const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1]?.toLowerCase() ?? "";
  if (ext === "mp4" || ext === "m4v") return "video/mp4";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  return "";
}

const isVideoLike = (f: { readonly type: string; readonly name: string }): boolean =>
  videoType(f) !== "" || /^video\//i.test(f.type) || /\.(mp4|m4v|mov|webm|avi|mkv|wmv|flv|3gp)$/i.test(f.name);

export function addFiles(items: IntakeItem[], files: Iterable<File>, newId: () => string, preview?: (f: File) => string): IntakeItem[] {
  const sig = (f: File) => [f.name, f.size, f.lastModified].join("|");
  const have = new Set(items.filter((i) => i.file).map((i) => sig(i.file as File)));
  const out = [...items];
  for (const f of files) {
    if (have.has(sig(f))) continue;
    have.add(sig(f));
    const image = isImageFileLike(f);
    const camera = image && isCameraPhotoFileLike(f);
    const audio = !image && isAudioLike(f);
    const video = !image && !audio && isVideoLike(f);
    out.push({
      id: newId(),
      kind: image ? "image" : video ? "video" : audio ? "audio" : "file",
      title: f.name.replace(/\.[^.]+$/, "").slice(0, 60),
      file: f,
      ...(((!camera && image) || (video && videoType(f) !== "")) && preview ? { src: preview(f) } : {}),
    });
  }
  return out;
}

const isDoc = (f: File) => f.type === PDF || f.type === PPTX || /\.(pdf|pptx)$/i.test(f.name);
export function verdict(item: IntakeItem, files: boolean | null): Verdict {
  const f = item.file;
  if ((item.kind !== "file" && item.kind !== "video" && item.kind !== "audio") || !f) return "";
  if (item.kind === "audio") {
    if (!audioType(f)) return "format";
    if (files === false) return "dest";
    if (f.size > ATTACH_MAX) return "size";
    return "";
  }
  if (item.kind === "video") {
    if (!videoType(f)) return "format";
    if (files === false) return "dest";
    if (f.size > ATTACH_MAX) return "size";
    return "";
  }
  if (/\.ppt$/i.test(f.name) || f.type === "application/vnd.ms-powerpoint") return "ppt";
  if (!isDoc(f)) return "format";
  if (files === false) return "dest";
  if (f.size > ATTACH_MAX) return "size";
  return "";
}
export function refit(items: IntakeItem[], { files, have }: { files: boolean | null; have: Iterable<string> }): IntakeItem[] {
  const keys = new Set([...have].map(urlKey));
  return items.map((i) => {
    const dup = i.kind === "link" && !!i.url && keys.has(urlKey(i.url));
    const skip = verdict(i, files) !== "";
    return !!i.dup === dup && !!i.skip === skip ? i : { ...i, dup, skip };
  });
}

export function withCard(items: IntakeItem[], id: string, card: Card | null): IntakeItem[] {
  return items.map((i) => {
    if (i.id !== id) return i;
    const next: IntakeItem = { ...i, loading: false };
    if (card?.title && !i.edited) next.title = card.title;
    if (card?.site) next.site = card.site;
    if (card?.desc) next.desc = card.desc;
    if (card?.src) next.src = card.src;
    return next;
  });
}
export function retitle(items: IntakeItem[], id: string, title: string): IntakeItem[] {
  const s = title.trim();
  return items.map((i) => {
    if (i.id !== id) return i;
    if (s && i.ask) {
      const { note: _note, ...rest } = i;
      return { ...rest, title: s, edited: true, ask: false };
    }
    return { ...i, title: s, edited: !!s };
  });
}
export const remove = (items: IntakeItem[], id: string): IntakeItem[] => items.filter((i) => i.id !== id);

const needsTitle = (i: IntakeItem): boolean => !!i.ask && !i.edited;
export const addable = (items: IntakeItem[]): IntakeItem[] => items.filter((i) => !i.dup && !i.skip);

const ORDER: GroupKey[] = ["ask", "image", "video", "audio", "file", "link", "text", "dup"];
export function groups(items: IntakeItem[]): Group[] {
  const keyOf = (i: IntakeItem): GroupKey => (i.dup ? "dup" : needsTitle(i) ? "ask" : i.kind);
  return ORDER.map((key) => ({
    key,
    items: items.filter((i) => keyOf(i) === key),
  })).filter((g) => g.items.length);
}
export function tally(items: IntakeItem[]): Tally {
  const n = (k: IntakeKind) => items.filter((i) => i.kind === k).length;
  return {
    image: n("image"),
    video: n("video"),
    audio: n("audio"),
    file: n("file"),
    link: n("link"),
    text: n("text"),
    dup: items.filter((i) => i.dup).length,
    ask: items.filter((i) => !i.dup && needsTitle(i)).length,
    add: addable(items).length,
  };
}
