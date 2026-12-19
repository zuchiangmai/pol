import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { formatMaterialClock, readTranscript, type SpeechToken, segsOfTokens, type TranscriptFile, type TranscriptSeg } from "@pol/app-kit";
import {
  type AiBilling,
  type AiSlot,
  asArray,
  asObject,
  billingAttempt,
  type CityServiceHub,
  ProviderError,
  providerJson,
  type ReportTranscription,
  type RoutedChatMessage,
  resolveSttChain,
  retryMedia,
  runTranscription,
  SONIOX_ASYNC_MODEL,
  SvcFailure,
  timedFetch,
  transcriptionJson,
} from "@pol/svc-kit";
import { decode } from "@pol/zu";

export interface StagedAttachmentFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface HostTranscriptSegment {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly timeLabel: string;
  readonly text: string;
  readonly speaker?: string;
}

export interface TranscribeAudioRequest {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly fileName?: string;
  readonly lang?: string;
  readonly signal?: AbortSignal;
}

export interface TranscribeAudioOutput {
  readonly provider?: string;
  readonly model?: string;
  readonly durationMs?: number;
  readonly text?: string;
  readonly segments: readonly HostTranscriptSegment[];
}

export type TranscribeAudioFn = (req: TranscribeAudioRequest) => Promise<TranscribeAudioOutput>;

export interface TranscribeHostAudioOptions {
  readonly requireTiming?: boolean;
  readonly jobId: string;
  readonly path?: string;
  readonly cid?: string;
  readonly transcriptText?: string;
  readonly mime?: string;
  readonly lang?: string;
  readonly attachments?: HostAttachmentStore;
  readonly readBlob?: (cid: string) => Promise<Uint8Array | undefined> | Uint8Array | undefined;
  readonly billing?: AiBilling | undefined;
  readonly transcribeAudio?: TranscribeAudioFn;
  readonly hub?: CityServiceHub;
  readonly signal?: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface TranscribeHostAudioResult {
  readonly source: "subtitle" | "text" | "callback" | "soniox" | "groq" | "openai";
  readonly model?: string;
  readonly durationMs: number;
  readonly text: string;
  readonly segments: readonly HostTranscriptSegment[];
  readonly transcript: TranscriptFile;
}

export interface HostModelCallInput {
  readonly messages: readonly RoutedChatMessage[];
  readonly slot: AiSlot;
  readonly maxTokens?: number;
  readonly think: boolean;
}

export interface HostModelCallOutput {
  readonly text: string;
  readonly model: string;
  readonly tokens: number;
}

const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

function safeJobSegment(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new Error("invalid jobId for attachment store");
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("invalid jobId for attachment store");
  }
  return cleaned;
}

export function normalizeStagedRelPath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed.includes("\u0000")) {
    throw new Error("attachment path must be a non-empty string without null bytes");
  }
  const abs = trimmed.startsWith("/") ? posix.normalize(trimmed) : posix.resolve("/workspace", trimmed);
  const rel =
    abs === "/workspace"
      ? "."
      : abs.startsWith("/workspace/")
        ? abs.slice("/workspace/".length)
        : !trimmed.startsWith("/")
          ? posix.normalize(trimmed)
          : "";
  if (!rel || rel === "." || rel === ".." || rel.startsWith("../") || rel.includes("/../")) {
    throw new Error(`path "${rawPath}" escapes /workspace`);
  }
  return rel;
}

export class HostAttachmentStore {
  private readonly baseDir?: string;
  private readonly memory = new Map<string, Map<string, Uint8Array>>();
  private tick = 0;

  constructor(storageRoot?: string) {
    if (storageRoot && storageRoot.trim() !== "") {
      this.baseDir = join(storageRoot, "agent-inputs");
    }
  }

  get hasDiskBacking(): boolean {
    return this.baseDir !== undefined;
  }

  private nextTouchEpochSec(): number {
    this.tick += 1;
    return Math.floor(1_700_000_000 + this.tick);
  }

  stageFiles(jobId: string, files: readonly StagedAttachmentFile[], maxJobs = 64): void {
    if (files.length === 0) return;
    const safeJob = safeJobSegment(jobId);
    if (this.baseDir) {
      const jobDir = join(this.baseDir, safeJob);
      mkdirSync(jobDir, { recursive: true, mode: 0o700 });
      for (const file of files) {
        const rel = normalizeStagedRelPath(file.path);
        const target = join(jobDir, ...rel.split("/"));
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        const tmp = `${target}.tmp.${randomBytes(6).toString("hex")}`;
        try {
          writeFileSync(tmp, file.bytes, { mode: 0o600 });
          chmodSync(tmp, 0o600);
          renameSync(tmp, target);
        } catch (err) {
          rmSync(tmp, { force: true });
          throw err;
        }
      }
      const stamp = this.nextTouchEpochSec();
      try {
        utimesSync(jobDir, stamp, stamp);
      } catch {
        undefined;
      }
      this.pruneOldJobs(maxJobs, safeJob);
      return;
    }

    const existing = this.memory.get(safeJob) ?? new Map<string, Uint8Array>();
    this.memory.delete(safeJob);
    for (const file of files) {
      const rel = normalizeStagedRelPath(file.path);
      const copy = new Uint8Array(file.bytes.byteLength);
      copy.set(file.bytes);
      existing.set(rel, copy);
    }
    this.memory.set(safeJob, existing);
    this.pruneOldJobs(maxJobs, safeJob);
  }

  copyJobFiles(fromJobId: string, toJobId: string): void {
    const safeFrom = safeJobSegment(fromJobId);
    const safeTo = safeJobSegment(toJobId);
    if (safeFrom === safeTo) return;
    const paths = this.listFiles(fromJobId);
    if (paths.length === 0) return;
    const files: StagedAttachmentFile[] = [];
    for (const rel of paths) {
      const bytes = this.readFile(fromJobId, rel);
      if (bytes) files.push({ path: rel, bytes });
    }
    if (files.length > 0) {
      this.stageFiles(toJobId, files);
    }
  }

  readFile(jobId: string, relOrWorkspacePath: string): Uint8Array | undefined {
    const safeJob = safeJobSegment(jobId);
    const rel = normalizeStagedRelPath(relOrWorkspacePath);
    const candidates = rel.includes("/") ? [rel] : [rel, `inputs/${rel}`];

    if (this.baseDir) {
      const jobDir = join(this.baseDir, safeJob);
      for (const cand of candidates) {
        const target = join(jobDir, ...cand.split("/"));
        if (existsSync(target) && statSync(target, { throwIfNoEntry: false })?.isFile()) {
          return new Uint8Array(readFileSync(target));
        }
      }
      return undefined;
    }

    const jobMap = this.memory.get(safeJob);
    if (!jobMap) return undefined;
    for (const cand of candidates) {
      const found = jobMap.get(cand);
      if (found) {
        const copy = new Uint8Array(found.byteLength);
        copy.set(found);
        return copy;
      }
    }
    return undefined;
  }

  listFiles(jobId: string): string[] {
    const safeJob = safeJobSegment(jobId);
    if (this.baseDir) {
      const jobDir = join(this.baseDir, safeJob);
      if (!existsSync(jobDir)) return [];
      const out: string[] = [];
      const walk = (dir: string, prefix: string): void => {
        const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.name.includes(".tmp.")) continue;
          const full = join(dir, entry.name);
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            walk(full, rel);
          } else if (entry.isFile()) {
            out.push(rel);
          }
        }
      };
      walk(jobDir, "");
      return out;
    }

    const jobMap = this.memory.get(safeJob);
    if (!jobMap) return [];
    return [...jobMap.keys()].sort((a, b) => a.localeCompare(b));
  }

  removeFile(jobId: string, path: string): void {
    const job = safeJobSegment(jobId);
    const rel = normalizeStagedRelPath(path);
    if (this.baseDir) rmSync(join(this.baseDir, job, rel), { force: true });
    else this.memory.get(job)?.delete(rel);
  }

  deleteJob(jobId: string): void {
    const safeJob = safeJobSegment(jobId);
    if (this.baseDir) {
      rmSync(join(this.baseDir, safeJob), { recursive: true, force: true });
    }
    this.memory.delete(safeJob);
  }

  pruneOldJobs(maxJobs = 64, protectedJobDir?: string): void {
    const cap = Math.max(1, Math.trunc(maxJobs));
    if (this.baseDir) {
      if (!existsSync(this.baseDir)) return;
      const entries = readdirSync(this.baseDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const full = join(this.baseDir ?? "", e.name);
          const mtimeMs = statSync(full, { throwIfNoEntry: false })?.mtimeMs ?? 0;
          return { name: e.name, full, mtimeMs };
        })
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
      let remaining = entries.length;
      for (const entry of entries) {
        if (remaining <= cap) break;
        if (protectedJobDir && entry.name === protectedJobDir) continue;
        rmSync(entry.full, { recursive: true, force: true });
        remaining -= 1;
      }
      return;
    }

    for (const key of [...this.memory.keys()]) {
      if (this.memory.size <= cap) break;
      if (protectedJobDir && key === protectedJobDir) continue;
      this.memory.delete(key);
    }
  }
}

function parseClockToMs(hStr: string | undefined, mStr: string, sStr: string, msStr?: string): number {
  const h = hStr ? Number.parseInt(hStr, 10) : 0;
  const m = Number.parseInt(mStr, 10);
  const s = Number.parseInt(sStr, 10);
  const msRaw = msStr ? msStr.padEnd(3, "0").slice(0, 3) : "0";
  const ms = Number.parseInt(msRaw, 10);
  return Math.max(0, ((h * 60 + m) * 60 + s) * 1000 + (Number.isFinite(ms) ? ms : 0));
}

function stripSubtitleMarkup(raw: string): { readonly speaker?: string; readonly text: string } {
  let speaker: string | undefined;
  const voiceMatch = /<v(?:\.[^>\s]+)*\s+([^>]+)>/i.exec(raw);
  if (voiceMatch?.[1]) {
    speaker = voiceMatch[1].trim();
  }
  const cleaned = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return speaker ? { speaker, text: cleaned } : { text: cleaned };
}

function parseSrtOrVttSegments(text: string): HostTranscriptSegment[] {
  const normalized = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cueTimeRe = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/;
  const out: HostTranscriptSegment[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0] ?? "")) continue;

    let timeIdx = -1;
    let match: RegExpExecArray | null = null;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = cueTimeRe.exec(lines[i] ?? "");
      if (m) {
        timeIdx = i;
        match = m;
        break;
      }
    }
    if (timeIdx < 0 || !match) continue;
    const startMs = parseClockToMs(match[1], match[2] ?? "0", match[3] ?? "0", match[4]);
    const endMs = Math.max(startMs + 200, parseClockToMs(match[5], match[6] ?? "0", match[7] ?? "0", match[8]));
    const bodyRaw = lines.slice(timeIdx + 1).join(" ");
    const { speaker, text: cueText } = stripSubtitleMarkup(bodyRaw);
    if (!cueText) continue;
    out.push({
      index: out.length + 1,
      startMs,
      endMs,
      timeLabel: formatMaterialClock(startMs),
      text: cueText,
      ...(speaker ? { speaker } : {}),
    });
  }
  return out;
}

function estimateSegmentDurationMs(text: string): number {
  let cjkCount = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch)) cjkCount += 1;
  }
  const words = text
    .replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;
  const estMs = Math.round(cjkCount * 240 + words * 380);
  return Math.max(2_500, Math.min(25_000, estMs));
}

function parsePlainTextTranscriptSegments(rawText: string): HostTranscriptSegment[] {
  const cleaned = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!cleaned) return [];

  const lineClockRe = /^\[?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?\]?(?:\s*[-–—:]\s*|\s+)(.+)$/;
  const rawLines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  const clocked: Array<{ readonly startMs: number; readonly text: string }> = [];
  for (const line of rawLines) {
    const m = lineClockRe.exec(line);
    if (m?.[5]) {
      const startMs = parseClockToMs(m[1], m[2] ?? "0", m[3] ?? "0", m[4]);
      clocked.push({ startMs, text: m[5].trim() });
    }
  }
  if (clocked.length >= 2 || (clocked.length === 1 && rawLines.length === 1)) {
    return clocked.map((item, idx): HostTranscriptSegment => {
      const nextStart = clocked[idx + 1]?.startMs;
      const endMs = nextStart !== undefined && nextStart > item.startMs ? nextStart : item.startMs + estimateSegmentDurationMs(item.text);
      return {
        index: idx + 1,
        startMs: item.startMs,
        endMs,
        timeLabel: formatMaterialClock(item.startMs),
        text: item.text,
      };
    });
  }

  const sentences = cleaned
    .split(/\n{2,}|(?<=[。！？.!?])\s+/u)
    .map((s) =>
      s
        .replace(/^#+\s*/, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((s) => s.length > 0);

  const out: HostTranscriptSegment[] = [];
  let cursorMs = 0;
  for (const sentence of sentences) {
    const dur = estimateSegmentDurationMs(sentence);
    out.push({
      index: out.length + 1,
      startMs: cursorMs,
      endMs: cursorMs + dur,
      timeLabel: formatMaterialClock(cursorMs),
      text: sentence,
    });
    cursorMs += dur;
  }
  return out;
}

function parseJsonTranscriptSegments(bytes: Uint8Array): HostTranscriptSegment[] | undefined {
  const tapeParsed = readTranscript(bytes);
  if (tapeParsed && tapeParsed.segs.length > 0) {
    return tapeParsed.segs
      .filter((s) => s.text.trim().length > 0)
      .map((s, idx): HostTranscriptSegment => {
        const startMs = Math.max(0, Math.round(s.t));
        const dur = s.d > 0 ? Math.round(s.d) : estimateSegmentDurationMs(s.text);
        return {
          index: idx + 1,
          startMs,
          endMs: startMs + dur,
          timeLabel: formatMaterialClock(startMs),
          text: s.text.trim(),
          ...(s.sp ? { speaker: s.sp } : {}),
        };
      });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return undefined;
  }
  const obj = asObject(parsed);
  const rawSegments = asArray(obj?.segments) ?? (Array.isArray(parsed) ? parsed : undefined);
  if (!rawSegments || rawSegments.length === 0) return undefined;

  const out: HostTranscriptSegment[] = [];
  for (const item of rawSegments) {
    const seg = asObject(item);
    const text = typeof seg?.text === "string" ? seg.text.trim() : "";
    if (!text) continue;
    const startMs =
      typeof seg?.startMs === "number" && Number.isFinite(seg.startMs)
        ? Math.max(0, Math.round(seg.startMs))
        : typeof seg?.start_ms === "number" && Number.isFinite(seg.start_ms)
          ? Math.max(0, Math.round(seg.start_ms))
          : typeof seg?.start === "number" && Number.isFinite(seg.start)
            ? Math.max(0, Math.round(seg.start * 1000))
            : out.length > 0
              ? (out[out.length - 1]?.endMs ?? 0)
              : 0;
    const endMs =
      typeof seg?.endMs === "number" && Number.isFinite(seg.endMs)
        ? Math.max(startMs + 200, Math.round(seg.endMs))
        : typeof seg?.end_ms === "number" && Number.isFinite(seg.end_ms)
          ? Math.max(startMs + 200, Math.round(seg.end_ms))
          : typeof seg?.end === "number" && Number.isFinite(seg.end)
            ? Math.max(startMs + 200, Math.round(seg.end * 1000))
            : startMs + estimateSegmentDurationMs(text);
    const speaker = typeof seg?.speaker === "string" && seg.speaker.trim() !== "" ? seg.speaker.trim() : undefined;
    out.push({
      index: out.length + 1,
      startMs,
      endMs,
      timeLabel: formatMaterialClock(startMs),
      text,
      ...(speaker ? { speaker } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function toTranscriptFile(segments: readonly HostTranscriptSegment[]): TranscriptFile {
  const segs: TranscriptSeg[] = segments.map((s) => ({
    t: Math.max(0, Math.round(s.startMs)),
    d: Math.max(20, Math.round(s.endMs - s.startMs)),
    sp: s.speaker ?? "1",
    text: s.text,
  }));
  return { segs };
}

export function parseTextTranscriptToFile(rawText: string): TranscriptFile | undefined {
  const trimmed = rawText.trim();
  if (!trimmed) return undefined;
  const bytes = Buffer.from(trimmed, "utf8");
  const segments =
    parseJsonTranscriptSegments(bytes) ??
    (/\d{1,2}:\d{2}[,.]\d{1,3}\s*-->/.test(trimmed) ? parseSrtOrVttSegments(trimmed) : undefined) ??
    parsePlainTextTranscriptSegments(trimmed);
  if (!segments.length) return undefined;
  return toTranscriptFile(segments);
}

export function decodeStoredTranscriptSegs(bytes: Uint8Array | undefined): readonly TranscriptSeg[] | undefined {
  if (!bytes) return undefined;
  const direct = readTranscript(bytes);
  if (direct?.segs.length) return direct.segs;
  try {
    const decoded = asObject(decode(bytes));
    const nested = asObject(decoded?.body);
    const rawText = typeof decoded?.text === "string" ? decoded.text : typeof nested?.text === "string" ? nested.text : undefined;
    if (!rawText) return undefined;
    return parseTextTranscriptToFile(rawText)?.segs;
  } catch {
    return undefined;
  }
}

function detectAudioMime(bytes: Uint8Array, pathHint?: string, explicitMime?: string): string {
  const cleanExplicit = explicitMime?.split(";")[0]?.trim().toLowerCase();
  if (cleanExplicit?.startsWith("audio/")) return cleanExplicit;

  const at = (i: number, ...b: number[]): boolean => bytes.byteLength >= i + b.length && b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x41, 0x56, 0x45)) return "audio/wav";
  if (at(0, 0x4f, 0x67, 0x67, 0x53)) return "audio/ogg";
  if (at(0, 0x66, 0x4c, 0x61, 0x43)) return "audio/flac";
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return "audio/webm";
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return "audio/mp4";
  if (at(0, 0x49, 0x44, 0x33) || (bytes.byteLength >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) {
    const ext = posix.extname((pathHint ?? "").toLowerCase());
    return ext === ".aac" ? "audio/aac" : "audio/mpeg";
  }

  const ext = posix.extname((pathHint ?? "").toLowerCase());
  switch (ext) {
    case ".m4a":
    case ".mp4":
      return "audio/mp4";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".webm":
      return "audio/webm";
    case ".ogg":
    case ".opus":
      return "audio/ogg";
    case ".aac":
      return "audio/aac";
    case ".flac":
      return "audio/flac";
    default:
      return "audio/mp4";
  }
}

function audioExtensionForMime(mime: string, pathHint?: string): string {
  const ext = posix.extname((pathHint ?? "").toLowerCase()).replace(/^\./, "");
  if (ext && ["m4a", "mp3", "wav", "webm", "ogg", "aac", "flac", "mp4"].includes(ext)) {
    return ext;
  }
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (base) {
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    case "audio/ogg":
      return "ogg";
    case "audio/flac":
      return "flac";
    case "audio/webm":
      return "webm";
    case "audio/aac":
      return "aac";
    default:
      return "m4a";
  }
}

function buildMultipartBytes(
  fileBytes: Uint8Array,
  fileName: string,
  mime: string,
  fields: Readonly<Record<string, string>>,
): { readonly body: Uint8Array<ArrayBuffer>; readonly contentType: string } {
  const boundary = `pol-stt-${randomBytes(12).toString("hex")}`;
  const enc = new TextEncoder();
  const fieldPrefix = Object.entries(fields)
    .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join("");
  const head = enc.encode(
    `${fieldPrefix}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.byteLength + fileBytes.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(fileBytes, head.byteLength);
  body.set(tail, head.byteLength + fileBytes.byteLength);
  return {
    body,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function requireSpeechTiming(start: unknown, end: unknown, scale = 1) {
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    start < 0 ||
    !Number.isSafeInteger(Math.round(start * scale)) ||
    !Number.isSafeInteger(Math.round(end * scale)) ||
    Math.round(end * scale) <= Math.round(start * scale)
  )
    throw new Error("The recording has invalid speech timestamps. Retry recognition.");
}

async function transcribeViaWhisperEndpoint(opts: {
  readonly requireTiming: boolean;
  readonly report: ReportTranscription;
  readonly providerLabel: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly fileName: string;
  readonly lang?: string;
  readonly fetcher: typeof fetch;
}): Promise<HostTranscriptSegment[]> {
  const wantsVerbose = opts.model.startsWith("whisper-");
  const fields: Record<string, string> = {
    model: opts.model,
    response_format: wantsVerbose ? "verbose_json" : "json",
    ...(opts.lang && /^[a-z]{2,3}$/i.test(opts.lang.trim()) ? { language: opts.lang.trim().toLowerCase() } : {}),
  };
  const multipart = buildMultipartBytes(opts.bytes, opts.fileName, opts.mime, fields);
  const endpoint = `${opts.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
  const res = await timedFetch(
    opts.providerLabel,
    opts.fetcher,
    endpoint,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${opts.apiKey}`,
        "content-type": multipart.contentType,
        "content-length": String(multipart.body.byteLength),
      },
      body: multipart.body,
    },
    180_000,
  );
  const answer = asObject(await transcriptionJson(opts.providerLabel, res, opts.report));
  const rawSegments = asArray(answer?.segments);
  if (rawSegments && rawSegments.length > 0) {
    const out: HostTranscriptSegment[] = [];
    for (const seg of rawSegments) {
      const o = asObject(seg);
      const text = typeof o?.text === "string" ? o.text.trim() : "";
      if (!text) continue;
      if (opts.requireTiming) requireSpeechTiming(o?.start, o?.end, 1000);
      const startMs = typeof o?.start === "number" && Number.isFinite(o.start) ? Math.max(0, Math.round(o.start * 1000)) : 0;
      const endMs =
        typeof o?.end === "number" && Number.isFinite(o.end)
          ? Math.max(startMs + (opts.requireTiming ? 1 : 200), Math.round(o.end * 1000))
          : startMs + estimateSegmentDurationMs(text);
      out.push({
        index: out.length + 1,
        startMs,
        endMs,
        timeLabel: formatMaterialClock(startMs),
        text,
      });
    }
    if (out.length > 0) return out;
  }

  if (opts.requireTiming) throw new Error("The recording needs timestamped speech.");
  const fullText = typeof answer?.text === "string" ? answer.text.trim() : "";
  return parsePlainTextTranscriptSegments(fullText);
}

async function transcribeViaSonioxEndpoint(opts: {
  readonly requireTiming: boolean;
  readonly report: ReportTranscription;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly fileName: string;
  readonly lang?: string;
  readonly fetcher: typeof fetch;
  readonly signal?: AbortSignal;
  readonly sleep: (ms: number) => Promise<void>;
}): Promise<HostTranscriptSegment[]> {
  const providerLabel = "Soniox";
  const url = (p: string): string => `${opts.baseUrl.replace(/\/+$/, "")}${p}`;
  const auth = { authorization: `Bearer ${opts.apiKey}` };
  const multipart = buildMultipartBytes(opts.bytes, opts.fileName, opts.mime, {});

  const uploaded = asObject(
    await providerJson(
      providerLabel,
      await timedFetch(
        providerLabel,
        opts.fetcher,
        url("/v1/files"),
        {
          method: "POST",
          headers: {
            ...auth,
            "content-type": multipart.contentType,
            "content-length": String(multipart.body.byteLength),
          },
          body: multipart.body,
        },
        180_000,
      ),
    ),
  );
  const fileId = typeof uploaded?.id === "string" ? uploaded.id.trim() : "";
  if (!fileId) throw new ProviderError(providerLabel, 502, "no file id returned");

  let jobId = "";
  try {
    opts.signal?.throwIfAborted();
    const hints = opts.lang && opts.lang.trim() !== "" ? [opts.lang.trim()] : ["en", "zh"];
    const created = asObject(
      await transcriptionJson(
        providerLabel,
        await timedFetch(
          providerLabel,
          opts.fetcher,
          url("/v1/transcriptions"),
          {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify({
              model: opts.model || SONIOX_ASYNC_MODEL,
              file_id: fileId,
              language_hints: hints,
              enable_speaker_diarization: true,
            }),
          },
          30_000,
        ),
        opts.report,
      ),
    );
    jobId = typeof created?.id === "string" ? created.id.trim() : "";
    if (!jobId) throw new ProviderError(providerLabel, 502, "no transcription id returned");

    let attempts = 0;
    while (true) {
      opts.signal?.throwIfAborted();
      const job = asObject(
        await providerJson(
          providerLabel,
          await timedFetch(providerLabel, opts.fetcher, url(`/v1/transcriptions/${jobId}`), { headers: auth }, 30_000),
        ),
      );
      if (job?.status === "completed" || job?.status === "error") opts.report(job, jobId);
      if (job?.status === "completed") break;
      if (job?.status === "error") {
        throw new ProviderError(providerLabel, 502, String(job.error_message ?? "the transcription failed"));
      }
      attempts += 1;
      if (attempts > 600) {
        throw new ProviderError(providerLabel, 504, "the transcription timed out");
      }
      await opts.sleep(attempts <= 2 ? 25 : attempts <= 10 ? 150 : 1_000);
    }

    opts.signal?.throwIfAborted();
    const transcript = asObject(
      await providerJson(
        providerLabel,
        await timedFetch(providerLabel, opts.fetcher, url(`/v1/transcriptions/${jobId}/transcript`), { headers: auth }, 120_000),
      ),
    );
    const tokens: SpeechToken[] = [];
    for (const rawTok of asArray(transcript?.tokens) ?? []) {
      const o = asObject(rawTok);
      if (!o || typeof o.text !== "string" || o.translation_status === "translation") continue;
      if (opts.requireTiming) {
        if (!/[\p{L}\p{N}]/u.test(o.text)) {
          const previous = tokens.at(-1);
          if (previous) tokens[tokens.length - 1] = { ...previous, text: (previous.text + o.text).slice(0, 200) };
          continue;
        }
        requireSpeechTiming(o.start_ms, o.end_ms);
      }
      const start = typeof o.start_ms === "number" && Number.isFinite(o.start_ms) ? Math.max(0, Math.round(o.start_ms)) : 0;
      const end = typeof o.end_ms === "number" && Number.isFinite(o.end_ms) ? Math.max(start, Math.round(o.end_ms)) : start;
      const speaker = o.speaker !== undefined && o.speaker !== null ? String(o.speaker).slice(0, 8) : undefined;
      tokens.push({
        text: o.text.slice(0, 200),
        start,
        end,
        ...(speaker ? { speaker } : {}),
      });
    }
    if (opts.requireTiming && !tokens.length) throw new Error("The recording needs timestamped speech.");
    const grouped = segsOfTokens(tokens);
    return grouped.map(
      (seg, idx): HostTranscriptSegment => ({
        index: idx + 1,
        startMs: seg.t,
        endMs: seg.t + (opts.requireTiming ? seg.d : Math.max(200, seg.d)),
        timeLabel: formatMaterialClock(seg.t),
        text: seg.text,
        ...(seg.sp ? { speaker: seg.sp } : {}),
      }),
    );
  } finally {
    const cleanup = (p: string) =>
      timedFetch(providerLabel, opts.fetcher, url(p), { method: "DELETE", headers: auth }, 10_000).catch(() => undefined);
    if (jobId) await cleanup(`/v1/transcriptions/${jobId}`);
    await cleanup(`/v1/files/${fileId}`);
  }
}

function isTextOrSubtitleFormat(bytes: Uint8Array, pathHint?: string, explicitMime?: string): "srt" | "vtt" | "json" | "text" | undefined {
  const ext = posix.extname((pathHint ?? "").toLowerCase());
  const mime = (explicitMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (ext === ".srt" || mime === "application/x-subrip") return "srt";
  if (ext === ".vtt" || mime === "text/vtt") return "vtt";
  if (ext === ".json" || mime === "application/json") return "json";
  if (ext === ".txt" || ext === ".md" || (mime.startsWith("text/") && mime !== "text/vtt")) return "text";

  if (
    ["audio/", "video/", "image/"].some((p) => mime.startsWith(p)) ||
    [".m4a", ".mp3", ".wav", ".webm", ".ogg", ".aac", ".flac", ".mp4"].includes(ext)
  ) {
    return undefined;
  }

  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
  if (head.includes(0x00)) return undefined;
  const textHead = head.toString("utf8");
  if (textHead.includes("\ufffd")) return undefined;
  const trimmed = textHead.trimStart();
  if (trimmed.startsWith("WEBVTT")) return "vtt";
  if (/^(?:\d+\r?\n)?\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(trimmed)) return "srt";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  return undefined;
}

function normalizeSegments(raw: readonly HostTranscriptSegment[], requireTiming = false): HostTranscriptSegment[] {
  if (requireTiming) for (const segment of raw) requireSpeechTiming(segment.startMs, segment.endMs);
  const sorted = [...raw].filter((s) => s.text.replace(/\s+/g, " ").trim().length > 0).sort((a, b) => a.startMs - b.startMs);
  if (requireTiming && !sorted.length) throw new Error("The recording needs timestamped speech.");
  return sorted.map((s, idx) => {
    const startMs = Math.max(0, Math.round(s.startMs));
    const endMs = requireTiming ? Math.round(s.endMs) : Math.max(startMs + 200, Math.round(s.endMs));
    return {
      index: idx + 1,
      startMs,
      endMs,
      timeLabel: formatMaterialClock(startMs),
      text: s.text.replace(/\s+/g, " ").trim(),
      ...(s.speaker ? { speaker: s.speaker } : {}),
    };
  });
}

export async function transcribeHostAudio(opts: TranscribeHostAudioOptions): Promise<TranscribeHostAudioResult> {
  opts.signal?.throwIfAborted();
  if (typeof opts.transcriptText === "string" && opts.transcriptText.trim() !== "") {
    if (opts.requireTiming) throw new Error("Use the original audio recording for speech recognition.");
    const rawBytes = new Uint8Array(Buffer.from(opts.transcriptText, "utf8"));
    const detected = isTextOrSubtitleFormat(rawBytes, opts.path, opts.mime) ?? "text";
    let parsed: HostTranscriptSegment[] = [];
    let source: "subtitle" | "text" = "text";
    if (detected === "srt" || detected === "vtt") {
      parsed = parseSrtOrVttSegments(opts.transcriptText);
      source = "subtitle";
    } else if (detected === "json") {
      parsed = parseJsonTranscriptSegments(rawBytes) ?? parsePlainTextTranscriptSegments(opts.transcriptText);
      source = "subtitle";
    } else {
      parsed = parsePlainTextTranscriptSegments(opts.transcriptText);
    }
    const segments = normalizeSegments(parsed);
    const durationMs = segments.reduce((max, s) => Math.max(max, s.endMs), 0);
    return {
      source,
      durationMs,
      text: segments.map((s) => s.text).join(" "),
      segments,
      transcript: toTranscriptFile(segments),
    };
  }

  let bytes: Uint8Array | undefined;
  const pathHint = opts.path;
  if (opts.path && opts.path.trim() !== "") {
    bytes = opts.attachments?.readFile(opts.jobId, opts.path);
    if (!bytes) {
      throw new Error(`audio or transcript attachment "${opts.path}" not found`);
    }
  } else if (opts.cid && opts.cid.trim() !== "") {
    bytes = opts.readBlob ? await opts.readBlob(opts.cid.trim()) : undefined;
    if (!bytes) {
      throw new SvcFailure("none", `audio or transcript blob ${opts.cid} is not held by this host`);
    }
  } else {
    throw new Error("transcribe_audio requires path, cid, or transcriptText");
  }

  opts.signal?.throwIfAborted();
  const textKind = isTextOrSubtitleFormat(bytes, pathHint, opts.mime);
  if (opts.requireTiming) {
    const sample = Buffer.from(bytes.subarray(0, 2048))
      .toString("utf8")
      .replace(/[\t\r\n]/gu, "");
    if (textKind || !/[\p{Cc}\ufffd]/u.test(sample)) throw new Error("Use the original audio recording for speech recognition.");
  }
  if (textKind !== undefined) {
    let rawSegs: HostTranscriptSegment[] | undefined;
    let source: "subtitle" | "text" = "subtitle";
    if (textKind === "json") {
      rawSegs = parseJsonTranscriptSegments(bytes);
    } else if (textKind === "srt" || textKind === "vtt") {
      rawSegs = parseSrtOrVttSegments(Buffer.from(bytes).toString("utf8"));
    } else {
      source = "text";
      rawSegs = parsePlainTextTranscriptSegments(Buffer.from(bytes).toString("utf8"));
    }
    if (rawSegs && rawSegs.length > 0) {
      const segments = normalizeSegments(rawSegs);
      const durationMs = segments.reduce((max, s) => Math.max(max, s.endMs), 0);
      return {
        source,
        durationMs,
        text: segments.map((s) => s.text).join(" "),
        segments,
        transcript: toTranscriptFile(segments),
      };
    }
  }

  const mime = detectAudioMime(bytes, pathHint, opts.mime);
  const ext = audioExtensionForMime(mime, pathHint);
  const fileName = pathHint ? posix.basename(pathHint) : `recording.${ext}`;

  const billing = opts.billing && billingAttempt(opts.billing);
  const custom = opts.transcribeAudio;
  if (custom) {
    const out = await runTranscription({
      audio: bytes,
      billing,
      target: { provider: "custom", model: "transcribe" },
      durationMs: (answer: TranscribeAudioOutput) =>
        answer.durationMs ?? answer.segments.reduce((latest, s) => Math.max(latest, s.endMs), 0),
      execute: () => {
        opts.signal?.throwIfAborted();
        return custom({
          bytes,
          mime,
          fileName,
          ...(opts.lang ? { lang: opts.lang } : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
      },
    });
    if (opts.requireTiming && !out.segments.length) throw new Error("The recording needs timestamped speech.");
    const rawSegs = out.segments.length > 0 ? out.segments : out.text ? parsePlainTextTranscriptSegments(out.text) : [];
    const segments = normalizeSegments(rawSegs, opts.requireTiming);
    const durationMs = out.durationMs ?? segments.reduce((max, s) => Math.max(max, s.endMs), 0);
    return {
      source: "callback",
      ...(out.model ? { model: out.model } : {}),
      durationMs,
      text: out.text?.trim() || segments.map((s) => s.text).join(" "),
      segments,
      transcript: toTranscriptFile(segments),
    };
  }

  const hub = opts.hub;
  const chain = hub ? resolveSttChain(hub.routes(), (p) => hub.hasUsableKey(p)) : [];
  if (!hub || chain.length === 0) {
    throw new SvcFailure("busy", "no speech-to-text provider key (Soniox, Groq, or OpenAI) is configured for this city");
  }

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const targets = opts.requireTiming
    ? chain.filter((target) => target.provider !== "openai" || !["gpt-4o-mini-transcribe", "gpt-4o-transcribe"].includes(target.model))
    : chain;
  if (!targets.length) throw new Error("The recording needs a speech model that returns timestamps.");
  let lastError: unknown;
  for (const target of targets) {
    opts.signal?.throwIfAborted();
    const key = hub.keyOf(target.provider);
    if (!key) continue;
    try {
      const source = target.provider;
      if (source !== "openai" && source !== "groq" && source !== "soniox") continue;
      const rawSegs = await runTranscription({
        audio: bytes,
        billing: billing && lastError ? billingAttempt(billing, "fallback") : billing,
        target,
        durationMs: (items: HostTranscriptSegment[]) => items.reduce((latest, s) => Math.max(latest, s.endMs), 0),
        execute: (report) => {
          opts.signal?.throwIfAborted();
          const shared = {
            report,
            requireTiming: opts.requireTiming === true,
            apiKey: key,
            bytes,
            mime,
            fileName,
            ...(opts.lang ? { lang: opts.lang } : {}),
            fetcher: hub.fetcher,
          };
          if (source === "soniox")
            return transcribeViaSonioxEndpoint({
              ...shared,
              baseUrl: "https://api.soniox.com",
              model: target.model || SONIOX_ASYNC_MODEL,
              ...(opts.signal ? { signal: opts.signal } : {}),
              sleep,
            });
          const openai = source === "openai";
          return transcribeViaWhisperEndpoint({
            ...shared,
            providerLabel: openai ? "OpenAI" : "Groq",
            baseUrl: openai ? "https://api.openai.com/v1" : "https://api.groq.com/openai/v1",
            model: target.model || (openai ? "gpt-4o-mini-transcribe" : "whisper-large-v3-turbo"),
          });
        },
      });
      const segments = normalizeSegments(rawSegs, opts.requireTiming);
      const durationMs = segments.reduce((max, s) => Math.max(max, s.endMs), 0);
      return {
        source,
        model: target.model,
        durationMs,
        text: segments.map((s) => s.text).join(" "),
        segments,
        transcript: toTranscriptFile(segments),
      };
    } catch (err) {
      opts.signal?.throwIfAborted();
      if (billing && !retryMedia(err)) throw err;
      lastError = err;
    }
  }

  if (lastError instanceof Error) throw lastError;
  throw new SvcFailure("busy", "speech-to-text transcription failed across configured providers");
}
