import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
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
import { formatMaterialClock, segsOfTokens, type TranscriptFile } from "@pol/app-kit";
import {
  type AiBilling,
  type AiSlot,
  audioExtOf,
  billingAttempt,
  type CityServiceHub,
  decodeStoredTranscriptSegs,
  detectAudioMime,
  estimateSegmentDurationMs,
  type HostTranscriptSegment,
  parseJsonTranscriptSegments,
  parsePlainTextTranscriptSegments,
  parseSrtOrVttSegments,
  parseTextTranscriptToFile,
  type RoutedChatMessage,
  requireSpeechTiming,
  resolveSttChain,
  retryMedia,
  runTranscription,
  SvcFailure,
  type TranscriptionResult,
  toTranscriptFile,
  transcribeSpeech,
} from "@pol/svc-kit";

export { decodeStoredTranscriptSegs, type HostTranscriptSegment, parseTextTranscriptToFile };

export interface StagedAttachmentFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly filePath?: string;
  readonly size?: number;
  readonly sha256?: string;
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
  readonly cut?: boolean;
}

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
          if (file.filePath) {
            try {
              linkSync(file.filePath, tmp);
            } catch {
              copyFileSync(file.filePath, tmp);
            }
          } else if (file.bytes) {
            writeFileSync(tmp, file.bytes, { mode: 0o600 });
          } else {
            throw new Error(`staged file "${file.path}" requires bytes or filePath`);
          }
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
      const raw = file.bytes.byteLength > 0 || !file.filePath ? file.bytes : new Uint8Array(readFileSync(file.filePath));
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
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
      if (this.baseDir) {
        const info = this.fileInfo(fromJobId, rel);
        if (info) files.push({ path: rel, bytes: new Uint8Array(0), filePath: info.filePath, size: info.size });
      } else {
        const bytes = this.readFile(fromJobId, rel);
        if (bytes) files.push({ path: rel, bytes });
      }
    }
    if (files.length > 0) {
      this.stageFiles(toJobId, files);
    }
  }

  fileInfo(jobId: string, relOrWorkspacePath: string): { readonly filePath: string; readonly size: number } | undefined {
    if (!this.baseDir) return undefined;
    const safeJob = safeJobSegment(jobId);
    const rel = normalizeStagedRelPath(relOrWorkspacePath);
    const candidates = rel.includes("/") ? [rel] : [rel, `inputs/${rel}`];
    const jobDir = join(this.baseDir, safeJob);
    for (const cand of candidates) {
      const target = join(jobDir, ...cand.split("/"));
      const stat = statSync(target, { throwIfNoEntry: false });
      if (stat?.isFile()) {
        return { filePath: target, size: stat.size };
      }
    }
    return undefined;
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

function segmentsFromSpeechResult(
  source: "soniox" | "groq" | "openai",
  result: TranscriptionResult,
  requireTiming: boolean,
): HostTranscriptSegment[] {
  if (source === "soniox") {
    return segsOfTokens(result.tokens).map(
      (seg, idx): HostTranscriptSegment => ({
        index: idx + 1,
        startMs: seg.t,
        endMs: seg.t + (requireTiming ? seg.d : Math.max(200, seg.d)),
        timeLabel: formatMaterialClock(seg.t),
        text: seg.text,
        ...(seg.sp ? { speaker: seg.sp } : {}),
      }),
    );
  }
  if (result.segments.length > 0) {
    return result.segments.map((seg, idx): HostTranscriptSegment => {
      const endMs = seg.timed
        ? Math.max(seg.startMs + (requireTiming ? 1 : 200), seg.endMs)
        : seg.startMs + estimateSegmentDurationMs(seg.text);
      return {
        index: idx + 1,
        startMs: seg.startMs,
        endMs,
        timeLabel: formatMaterialClock(seg.startMs),
        text: seg.text,
        ...(seg.speaker ? { speaker: seg.speaker } : {}),
      };
    });
  }
  return parsePlainTextTranscriptSegments(result.text);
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

function normalizeSegments(raw: readonly HostTranscriptSegment[], requireTiming = false, hasUntimedText = false): HostTranscriptSegment[] {
  if (requireTiming) for (const segment of raw) requireSpeechTiming(segment.startMs, segment.endMs);
  const sorted = [...raw].filter((s) => s.text.replace(/\s+/g, " ").trim().length > 0).sort((a, b) => a.startMs - b.startMs);
  if (requireTiming && !sorted.length && hasUntimedText) throw new Error("The recording needs timestamped speech.");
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
  const ext = audioExtOf(mime, pathHint);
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
    const untimedText = out.text?.trim() ?? "";
    if (opts.requireTiming && !out.segments.length && untimedText !== "") {
      throw new Error("The recording needs timestamped speech.");
    }
    const rawSegs = out.segments.length > 0 ? out.segments : untimedText ? parsePlainTextTranscriptSegments(untimedText) : [];
    const segments = normalizeSegments(rawSegs, opts.requireTiming, untimedText !== "");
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
        execute: async (report) => {
          const result = await transcribeSpeech({
            target,
            key,
            audio: bytes,
            mime,
            fileName,
            langs: opts.lang?.trim() ? [opts.lang.trim()] : undefined,
            requireTiming: opts.requireTiming === true,
            fetcher: hub.fetcher,
            signal: opts.signal,
            sleep: opts.sleep,
            report,
          });
          return segmentsFromSpeechResult(source, result, opts.requireTiming === true);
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
