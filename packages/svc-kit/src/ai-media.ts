import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { posix } from "node:path";
import { type Live, readLive } from "@pol/boot/config";
import type { AiReceipt } from "./ai-budget.ts";
import { type AiBilling, AiPreflightError, type AiQuote, billingAttempt, ChargedFailure, runBillable } from "./ai-execution.ts";
import { type ModelTarget, OPENROUTER_IMAGE_MODEL, resolveArtChain, SONIOX_ASYNC_MODEL } from "./catalog.ts";
import { SvcFailure } from "./provider.ts";
import type { CityServiceHub } from "./router.ts";
import { asArray, asObject, int, ProviderError, providerJson, timedFetch } from "./svc-kit.ts";

const OPENROUTER = "https://openrouter.ai/api/v1";
const SONIOX_MAX_SECONDS = 300 * 60;
const GROQ_MIN_SECONDS = 10;

const GEMINI_IMAGE_CEILING = Math.ceil(65_536 * 0.3) + 39_000;

type ReportMediaUsage = (answer: unknown, requestId?: string | null) => void;
export type ReportTranscription = ReportMediaUsage;

function positive(n: unknown): number | undefined {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
}

function count(n: unknown): number | undefined {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function mediaUsage(answer: unknown) {
  const data = asObject(answer);
  return asObject(data?.usage) ?? asObject(asObject(data?.error)?.usage);
}

function usageOf(answer: unknown, requestId?: string | null) {
  const data = asObject(answer);
  const usage = mediaUsage(answer);
  const dollars = usage?.cost_usd ?? usage?.cost;
  const cost = typeof dollars === "number" && dollars >= 0 && dollars <= 1_000_000 ? Math.round(dollars * 1_000_000) : undefined;
  const id = data?.id ?? requestId;
  const receipt = typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,256}$/.test(id) ? id : undefined;
  const input = count(usage?.input_tokens) ?? count(usage?.prompt_tokens);
  const output = count(usage?.output_tokens) ?? count(usage?.completion_tokens);
  return {
    ...(receipt ? { receipt } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(output !== undefined ? { output } : {}),
    ...(cost !== undefined ? { cost } : {}),
  };
}

async function mediaJson(provider: string, res: Response, report?: ReportMediaUsage): Promise<unknown> {
  const requestId = res.headers.get("x-request-id") ?? res.headers.get("x-generation-id");
  if (!res.ok && report) {
    const answer: unknown = await res.json().catch(() => undefined);
    report(answer, requestId);
    throw new ProviderError(provider, res.status);
  }
  const answer = await providerJson(provider, res);
  report?.(answer, requestId);
  return answer;
}

export { mediaJson as transcriptionJson };

export function retryMedia(error: unknown) {
  if (error instanceof AiPreflightError) return error.word === "busy";
  return error instanceof ProviderError && (error.status === 404 || error.status === 429);
}

export function startMedia<T>(run: (dispatch: () => void) => Promise<T>) {
  let dispatch = () => {};
  const started = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  const result = run(dispatch);
  return { started: Promise.race([started, result]), result };
}

export const IMAGE_ASPECTS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"] as const;

export interface ImageRequest {
  readonly prompt: string;
  readonly aspect: string;
  readonly user: string;
}

export interface GeneratedImage {
  readonly bytes: Uint8Array;
  readonly mime: string;
}

export interface ImageDriver {
  readonly provider: string;
  readonly model: string;
  readonly base?: string;
  readonly resolution?: string;
  draw(request: ImageRequest, key: string, report?: ReportMediaUsage): Promise<GeneratedImage>;
}

export function imageType(bytes: Uint8Array): string | undefined {
  const at = (i: number, ...b: number[]) => b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return undefined;
}

interface ImageOptions {
  readonly request: ImageRequest;
  readonly timeoutMs: number;
  readonly maxBytes?: number;
  readonly resolution?: string;
  readonly base?: string;
}

function gptImage(target: ModelTarget, aspect: string, resolution = "1K") {
  if (target.provider !== "openai" && target.provider !== "openrouter") return;
  const model = target.provider === "openrouter" ? target.model.match(/^openai\/(.+)$/)?.[1] : target.model;
  if (!model || !/^gpt-image-2\.5-(flare|sunburst)(-2026-09-08)?$/.test(model)) return;
  if (!IMAGE_ASPECTS.some((ratio) => ratio === aspect)) throw new SvcFailure("bad", "Choose a supported aspect ratio.");
  const [x = 1, y = 1] = aspect.split(":").map(Number);
  const scale = resolution === "2K" ? 2 : resolution === "1.5K" ? 1.5 : resolution === "768" ? 0.75 : resolution === "512" ? 0.5 : 1;
  const edge = (x === y ? 1024 : 1536) * scale;
  const unit = 16 * Math.max(Math.ceil(Math.sqrt(655_360 / (x * y)) / 16), Math.round(edge / Math.max(x, y) / 16));
  const width = x * unit;
  const height = y * unit;
  const cells = 48 * Math.round((48 * Math.min(x, y)) / Math.max(x, y));
  const output = Math.ceil((cells * (2_000_000 + width * height)) / 4_000_000);
  return { size: `${width}x${height}`, quality: "high", output };
}

export async function fetchImage(
  opts: ImageOptions & {
    readonly target: ModelTarget;
    readonly key: string;
    readonly fetcher: typeof fetch;
    readonly report?: ReportMediaUsage | undefined;
  },
): Promise<GeneratedImage> {
  const { target, request, key } = opts;
  const openai = target.provider === "openai";
  const gpt = gptImage(target, request.aspect, opts.resolution);
  const provider = openai ? "OpenAI" : "OpenRouter";
  const base = (opts.base ?? OPENROUTER).replace(/\/$/, "");
  const maxBytes = opts.maxBytes ?? 8 * 1024 * 1024;
  const res = await timedFetch(
    provider,
    opts.fetcher,
    openai ? "https://api.openai.com/v1/images/generations" : `${base}/images`,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: target.model,
        prompt: request.prompt,
        n: 1,
        ...(gpt
          ? { size: gpt.size, quality: gpt.quality }
          : openai
            ? {}
            : { aspect_ratio: request.aspect, resolution: opts.resolution ?? "1K" }),
        ...(openai ? { safety_identifier: request.user } : { response_format: "b64_json", user: request.user }),
        ...(!openai && target.zdr ? { provider: { zdr: true, data_collection: "deny" } } : {}),
      }),
    },
    opts.timeoutMs,
  );
  if (Number(res.headers.get("content-length")) > maxBytes * 1.4 + 65_536) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError(provider, 502, "the picture is larger than the host keeps");
  }
  const answer = asObject(await mediaJson(provider, res, opts.report));
  const first = asObject(asArray(answer?.data)?.[0]);
  const b64 = typeof first?.b64_json === "string" ? first.b64_json : "";
  if (!b64) throw new ProviderError(provider, 502, "the answer has no picture");
  if (b64.length > Math.ceil(maxBytes / 3) * 4 + 4) throw new ProviderError(provider, 502, "the picture is larger than the host keeps");
  const bytes = new Uint8Array(Buffer.from(b64, "base64"));
  if (bytes.length > maxBytes) throw new ProviderError(provider, 502, "the picture is larger than the host keeps");
  const mime = imageType(bytes);
  if (!mime) throw new ProviderError(provider, 502, "the answer is not a PNG, JPEG or WebP picture");
  return { bytes, mime };
}

interface CityImageOptions extends ImageOptions {
  readonly hub?: CityServiceHub | undefined;
  readonly driver?: ImageDriver | undefined;
  readonly key?: string;
  readonly model?: string;
  readonly billing?: AiBilling | undefined;
  readonly microsPerImage?: Live<number> | undefined;
  readonly onDispatch?: (target: ModelTarget) => void;
}

function imageQuote(target: ModelTarget, opts: CityImageOptions) {
  const resolution = opts.driver?.resolution ?? opts.resolution ?? "1K";
  const base = opts.driver ? opts.driver.base : (opts.base ?? OPENROUTER);
  const configured = positive(
    opts.microsPerImage === undefined ? opts.billing?.ledger.unitPrice("image", target.provider) : readLive(opts.microsPerImage),
  );
  const gemini =
    target.provider === "openrouter" &&
    target.model === "google/gemini-2.5-flash-image" &&
    base?.replace(/\/$/, "") === OPENROUTER &&
    resolution === "1K";
  const gpt =
    target.provider === "openai" || base?.replace(/\/$/, "") === OPENROUTER ? gptImage(target, opts.request.aspect, resolution) : undefined;
  const estimate = gpt ? (Buffer.byteLength(opts.request.prompt) + 256) * 5 + gpt.output * 30 : gemini ? GEMINI_IMAGE_CEILING : 0;
  const spec = gpt ? `${gpt.size}/${gpt.quality}` : `${resolution}/${opts.request.aspect}`;
  const rates = gemini ? "0.3/30" : gpt ? "5/8/30" : "unknown";
  const quote: AiQuote = {
    provider: target.provider,
    model: target.model,
    ceiling: Math.max(estimate, configured ?? 0) || undefined,
    price: `image:${spec}:micros/token=${rates}:unit=${configured ?? "unknown"}`,
  };
  let usage: ReturnType<typeof usageOf> = {};
  let units = 0;
  let tokenCost: number | undefined;
  const report: ReportMediaUsage = (answer, id) => {
    usage = usageOf(answer, id);
    units = asArray(asObject(answer)?.data)?.length ?? 0;
    if (gpt) {
      const raw = mediaUsage(answer);
      const details = asObject(raw?.input_tokens_details);
      const images = count(details?.image_tokens) ?? 0;
      const text = count(details?.text_tokens) ?? (usage.input !== undefined ? usage.input - images : undefined);
      const output = count(asObject(raw?.output_tokens_details)?.image_tokens) ?? usage.output;
      if (text !== undefined && text >= 0 && output !== undefined) tokenCost = text * 5 + images * 8 + output * 30;
    } else if (gemini && usage.input !== undefined && usage.output !== undefined) {
      tokenCost = Math.round(usage.input * 0.3 + usage.output * 30);
    }
  };
  function receipt(succeeded: boolean): AiReceipt | undefined {
    const billedUnits = units || (succeeded ? 1 : 0);
    if (usage.cost !== undefined) return { ...usage, cost: usage.cost, source: "provider", units: billedUnits };
    if (tokenCost !== undefined) return { ...usage, cost: tokenCost, source: "catalog", units: billedUnits, estimated: true };
    if (succeeded && configured)
      return { ...usage, cost: configured * billedUnits, source: "configured", units: billedUnits, estimated: true };
    return undefined;
  }
  return { quote, report, receipt };
}

export function imageTargets(hub: CityServiceHub): ModelTarget[] {
  return resolveArtChain(hub.routes(), (p) => (p === "openai" || p === "openrouter") && hub.hasUsableKey(p));
}

export async function drawCityImage(opts: CityImageOptions): Promise<GeneratedImage> {
  const { driver, hub, request } = opts;
  const targets = driver ? [{ provider: driver.provider.toLowerCase(), model: driver.model }] : hub ? imageTargets(hub) : [];
  if (!targets.length && opts.key && !hub?.routes().art.zdr) {
    targets.push({ provider: "openrouter", model: opts.model ?? OPENROUTER_IMAGE_MODEL });
  }
  const billing = opts.billing && billingAttempt(opts.billing);
  let last: unknown;
  for (const target of targets) {
    const key = driver ? opts.key : (hub?.keyOf(target.provider) ?? (target.provider === "openrouter" ? opts.key : undefined));
    if (!key) continue;
    const { quote, report, receipt } = imageQuote(target, opts);
    try {
      return await runBillable(
        billing && last ? billingAttempt(billing, "fallback") : billing,
        quote,
        async () => {
          opts.onDispatch?.(target);
          try {
            return driver
              ? await driver.draw(request, key, report)
              : await fetchImage({ ...opts, target, key, fetcher: hub?.fetcher ?? fetch, report });
          } catch (err) {
            const charged = receipt(false);
            if (charged && err instanceof ProviderError && !(err instanceof ChargedFailure)) throw new ChargedFailure(err, charged);
            throw err;
          }
        },
        () => receipt(true),
      );
    } catch (err) {
      if (err instanceof AiPreflightError || !retryMedia(err) || (err instanceof ChargedFailure && err.usage.cost > 0)) throw err;
      last = err;
    }
  }
  throw last ?? new SvcFailure("busy", "Image generation is unavailable.");
}

export type AudioInput = Uint8Array | { readonly size: number; readonly file: FileHandle };

async function audioDuration(audio: AudioInput): Promise<number | undefined> {
  try {
    const { Input, BufferSource, CustomSource, MP4, WEBM, OGG, MP3, WAVE, FLAC, ADTS, QTFF, MATROSKA } = await import("mediabunny");
    const source =
      audio instanceof Uint8Array
        ? new BufferSource(audio)
        : new CustomSource({
            getSize: () => audio.size,
            prefetchProfile: "fileSystem",
            async read(start, end) {
              const length = end - start;
              if (length > 8 * 1024 * 1024) throw new RangeError("Recording metadata is too large.");
              const { buffer, bytesRead } = await audio.file.read(Buffer.alloc(length), 0, length, start);
              return buffer.subarray(0, bytesRead);
            },
          });
    const input = new Input({ formats: [MP4, WEBM, OGG, MP3, WAVE, FLAC, ADTS, QTFF, MATROSKA], source });
    try {
      const tracks = await input.getAudioTracks();
      if (!tracks.length) return undefined;
      return positive(await input.computeDuration(tracks, { skipLiveWait: true }));
    } finally {
      input.dispose();
    }
  } catch {
    return undefined;
  }
}

interface TranscriptionOptions<T> {
  readonly billing?: AiBilling | undefined;
  readonly target: ModelTarget;
  readonly microsPerSecond?: number | undefined;
  readonly audio?: AudioInput | undefined;
  readonly maxSeconds?: number | undefined;
  readonly execute: (report: ReportTranscription) => Promise<T>;
  readonly durationMs: (value: T) => number | undefined;
  readonly check?: (seconds: number) => void;
  readonly onSeconds?: (seconds: number) => void;
}

export async function runTranscription<T>(opts: TranscriptionOptions<T>): Promise<T> {
  if (!opts.billing) return opts.execute(() => {});
  const provider = opts.target.provider.toLowerCase();
  const rate = positive(opts.microsPerSecond ?? opts.billing.ledger.unitPrice("transcription", provider));
  const measured = opts.audio && (await audioDuration(opts.audio));
  const minimum = provider === "groq" ? GROQ_MIN_SECONDS : 1;
  const round = (seconds: number) => Math.max(minimum, Math.ceil(seconds));
  const bound = measured ?? positive(opts.maxSeconds) ?? (provider === "soniox" ? SONIOX_MAX_SECONDS : undefined);
  const quote: AiQuote = {
    provider,
    model: opts.target.model,
    ceiling: rate && bound ? round(bound) * rate : undefined,
    price: `audio:micros/second=${rate ?? "unknown"}:min=${minimum}`,
  };
  if (measured) opts.check?.(round(measured));
  let nativeSeconds: number | undefined;
  let usage: ReturnType<typeof usageOf> = {};
  let accepted = false;
  const report: ReportTranscription = (answer, id) => {
    const data = asObject(answer);
    const raw = asObject(data?.usage);
    const ms = positive(data?.audio_duration_ms);
    const completed = provider === "soniox" ? data?.status === "completed" : data?.status !== "failed" && data?.status !== "error";
    const duration = ms ? ms / 1000 : positive(data?.duration);
    nativeSeconds = positive(raw?.seconds) ?? (completed ? duration : undefined) ?? nativeSeconds;
    usage = { ...usage, ...usageOf(answer, id) };
  };
  function receipt(fallback?: number): AiReceipt | undefined {
    const seconds = nativeSeconds ?? fallback;
    const units = seconds && round(seconds);
    if (units) opts.onSeconds?.(units);
    if (usage.cost !== undefined) return { ...usage, cost: usage.cost, source: "provider", ...(units ? { units } : {}) };
    if (rate && units)
      return { ...usage, cost: rate * units, units, source: "configured", estimated: true, provisional: !nativeSeconds && !measured };
    return undefined;
  }
  return runBillable(
    opts.billing,
    quote,
    async (record) => {
      try {
        return await opts.execute((answer, id) => {
          report(answer, id);
          const data = asObject(answer);
          if (provider === "soniox" && !accepted && data?.id && !data.error) {
            accepted = true;
            if (usage.receipt) record(usage.receipt);
          }
        });
      } catch (err) {
        if (err instanceof ChargedFailure) throw err;
        const payment = receipt();
        const failure =
          accepted && err instanceof ProviderError ? new ProviderError(err.provider, 502, "transcription status unknown") : err;
        if (payment) throw new ChargedFailure(failure instanceof ProviderError ? failure : new ProviderError(provider, 502), payment);
        throw failure;
      }
    },
    (result) => {
      const ms = positive(opts.durationMs(result));
      return receipt(measured ?? (ms && ms / 1000));
    },
  );
}

const SAFE_MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;
const KNOWN_AUDIO_EXTS = new Set(["m4a", "mp3", "wav", "webm", "ogg", "aac", "flac", "mp4"]);
const EXT_MIME: Readonly<Record<string, string>> = {
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  webm: "audio/webm",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  aac: "audio/aac",
  flac: "audio/flac",
};
const MIME_EXT: Readonly<Record<string, string>> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/ogg": "ogg",
  "audio/opus": "ogg",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/aac": "aac",
  "audio/x-aac": "aac",
  "audio/webm": "webm",
};
const MAX_TRANSCRIPTION_TOKENS = 60_000;
const WHISPER_DEFAULT_TIMEOUT_MS = 180_000;
const SONIOX_UPLOAD_TIMEOUT_MS = 180_000;
const SONIOX_REQUEST_TIMEOUT_MS = 30_000;
const SONIOX_TRANSCRIPT_TIMEOUT_MS = 120_000;
const SONIOX_CLEANUP_TIMEOUT_MS = 10_000;
const SONIOX_DEFAULT_WAIT_MS = 600_000;

export interface AudioStream {
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

export type AudioSource = Uint8Array | AudioStream;

export interface TranscriptionToken {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface TranscriptionSegment {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly timed: boolean;
  readonly speaker?: string;
}

export interface TranscriptionUsage {
  readonly receipt?: string;
  readonly input?: number;
  readonly output?: number;
  readonly cost?: number;
  readonly seconds?: number;
}

export interface TranscriptionResult {
  readonly provider: string;
  readonly model: string;
  readonly text: string;
  readonly durationMs?: number;
  readonly tokens: TranscriptionToken[];
  readonly segments: readonly TranscriptionSegment[];
  readonly usage?: TranscriptionUsage;
}

export function detectAudioMime(bytes: Uint8Array, pathHint?: string, explicitMime?: string): string {
  const cleanExplicit = explicitMime?.split(";")[0]?.trim().toLowerCase();
  if (cleanExplicit?.startsWith("audio/")) return cleanExplicit;
  const at = (i: number, ...b: number[]): boolean => bytes.byteLength >= i + b.length && b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x41, 0x56, 0x45)) return "audio/wav";
  if (at(0, 0x4f, 0x67, 0x67, 0x53)) return "audio/ogg";
  if (at(0, 0x66, 0x4c, 0x61, 0x43)) return "audio/flac";
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return "audio/webm";
  if (at(4, 0x66, 0x74, 0x79, 0x70)) return "audio/mp4";
  const ext = posix.extname((pathHint ?? "").toLowerCase()).slice(1);
  if (at(0, 0x49, 0x44, 0x33) || (bytes.byteLength >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) {
    return ext === "aac" ? "audio/aac" : "audio/mpeg";
  }
  return EXT_MIME[ext] ?? "audio/mp4";
}

export function audioExtOf(mime: string, pathHint?: string): string {
  const hintExt = posix.extname((pathHint ?? "").toLowerCase()).slice(1);
  if (hintExt && KNOWN_AUDIO_EXTS.has(hintExt)) return hintExt;
  return MIME_EXT[mime.split(";")[0]?.trim().toLowerCase() ?? ""] ?? "webm";
}

function asAudioStream(audio: AudioSource): AudioStream {
  if (!(audio instanceof Uint8Array)) return audio;
  return {
    size: audio.byteLength,
    stream: () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          if (audio.byteLength > 0) c.enqueue(audio);
          c.close();
        },
      }),
  };
}

export function multipartAudio(
  audio: AudioSource,
  mime: string,
  opts?: { readonly fileName?: string | undefined; readonly fields?: Readonly<Record<string, string>> | undefined },
): { body: ReadableStream<Uint8Array>; type: string; length: number } {
  const source = asAudioStream(audio);
  const boundary = `pol-${randomBytes(12).toString("hex")}`;
  const type = SAFE_MIME.test(mime) ? mime : "application/octet-stream";
  const fileName = opts?.fileName?.replace(/["\r\n\\]/g, "_").trim() || "recording";
  const enc = new TextEncoder();
  const fieldPrefix = opts?.fields
    ? Object.entries(opts.fields)
        .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k.replace(/["\r\n\\]/g, "_")}"\r\n\r\n${v}\r\n`)
        .join("")
    : "";
  const head = enc.encode(
    `${fieldPrefix}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${type}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => c.enqueue(head),
    async pull(c) {
      if (done) return;
      reader ??= source.stream().getReader();
      const next = await reader.read();
      if (!next.done) return c.enqueue(next.value);
      done = true;
      c.enqueue(tail);
      c.close();
    },
    cancel: async (why) => reader?.cancel(why),
  });
  return { body, type: `multipart/form-data; boundary=${boundary}`, length: head.byteLength + source.size + tail.byteLength };
}

export function requireSpeechTiming(start: unknown, end: unknown, scale = 1): void {
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    start < 0 ||
    !Number.isSafeInteger(Math.round(start * scale)) ||
    !Number.isSafeInteger(Math.round(end * scale)) ||
    Math.round(end * scale) <= Math.round(start * scale)
  ) {
    throw new Error("The recording has invalid speech timestamps. Retry recognition.");
  }
}

async function speechFetch(
  provider: string,
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  signal?.throwIfAborted();
  try {
    return await timedFetch(provider, fetcher, url, signal ? { ...init, signal } : init, timeoutMs);
  } catch (err) {
    signal?.throwIfAborted();
    throw err;
  }
}

async function speechSleep(ms: number, signal?: AbortSignal, customSleep?: (ms: number) => Promise<void>): Promise<void> {
  signal?.throwIfAborted();
  if (customSleep) {
    await customSleep(ms);
    signal?.throwIfAborted();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function finishTranscription(
  provider: string,
  model: string,
  text: string,
  tokens: TranscriptionToken[],
  segments: readonly TranscriptionSegment[],
  explicitMs: number | undefined,
  fallbackEndMs: number,
  seconds: number | undefined,
  parsedUsage: ReturnType<typeof usageOf>,
): TranscriptionResult {
  const durationMs = explicitMs ?? (fallbackEndMs > 0 ? fallbackEndMs : undefined);
  const usage =
    seconds !== undefined || Object.keys(parsedUsage).length > 0
      ? { ...parsedUsage, ...(seconds !== undefined ? { seconds } : {}) }
      : undefined;
  return {
    provider,
    model,
    text,
    ...(durationMs !== undefined ? { durationMs } : {}),
    tokens,
    segments,
    ...(usage ? { usage } : {}),
  };
}

export interface TranscriptionDriverOptions {
  readonly base?: string | undefined;
  readonly key: string;
  readonly audio: AudioSource;
  readonly mime: string;
  readonly fileName?: string | undefined;
  readonly langs?: readonly string[] | undefined;
  readonly prompt?: string | undefined;
  readonly diarization?: boolean | undefined;
  readonly speakerMaxChars?: number | undefined;
  readonly requireTiming?: boolean | undefined;
  readonly maxTokens?: number | undefined;
  readonly timeoutMs?: Live<number> | undefined;
  readonly uploadTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly transcriptTimeoutMs?: number | undefined;
  readonly waitMs?: Live<number> | undefined;
  readonly pollMs?: Live<number> | undefined;
  readonly maxAttempts?: number | undefined;
  readonly fetcher?: typeof fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly report?: ReportTranscription | undefined;
}

export interface WhisperTranscriptionOptions extends TranscriptionDriverOptions {
  readonly provider?: string | undefined;
  readonly model: Live<string>;
}

export interface SonioxTranscriptionOptions extends TranscriptionDriverOptions {
  readonly model?: Live<string> | undefined;
}

export interface SpeechTranscriptionOptions extends TranscriptionDriverOptions {
  readonly target: ModelTarget;
}

export async function transcribeWhisper(opts: WhisperTranscriptionOptions): Promise<TranscriptionResult> {
  opts.signal?.throwIfAborted();
  const provider = opts.provider ?? "OpenAI";
  const currentModel = readLive(opts.model);
  const defaultBase = provider.toLowerCase() === "groq" ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1";
  const endpoint = `${(opts.base ?? defaultBase).replace(/\/+$/, "")}/audio/transcriptions`;
  const timeoutMs = opts.timeoutMs !== undefined ? readLive(opts.timeoutMs) : WHISPER_DEFAULT_TIMEOUT_MS;
  const maxTokens = opts.maxTokens ?? MAX_TRANSCRIPTION_TOKENS;
  const singleLang = opts.langs?.length === 1 ? opts.langs[0]?.trim() : undefined;
  const language = singleLang && /^[a-z]{2,3}$/i.test(singleLang) ? singleLang.toLowerCase() : undefined;
  const fields: Record<string, string> = {
    model: currentModel,
    response_format: currentModel.startsWith("whisper-") ? "verbose_json" : "json",
    ...(language ? { language } : {}),
    ...(opts.prompt ? { prompt: opts.prompt } : {}),
  };
  const safeMime = SAFE_MIME.test(opts.mime) ? opts.mime : "application/octet-stream";
  const form = multipartAudio(opts.audio, opts.mime, { fileName: opts.fileName ?? `recording.${audioExtOf(safeMime)}`, fields });
  const req: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { authorization: `Bearer ${opts.key}`, "content-type": form.type, "content-length": String(form.length) },
    body: form.body,
    duplex: "half",
  };
  let capturedId: string | null | undefined;
  const res = await speechFetch(provider, opts.fetcher ?? fetch, endpoint, req, timeoutMs, opts.signal);
  const rawAnswer = await mediaJson(provider, res, (ans, reqId) => {
    capturedId = reqId;
    opts.report?.(ans, reqId);
  });
  opts.signal?.throwIfAborted();
  const answer = asObject(rawAnswer);
  const tokens: TranscriptionToken[] = [];
  const segments: TranscriptionSegment[] = [];
  for (const seg of asArray(answer?.segments) ?? []) {
    const o = asObject(seg);
    if (!o || typeof o.text !== "string") continue;
    const hasStart = typeof o.start === "number" && Number.isFinite(o.start);
    const hasEnd = typeof o.end === "number" && Number.isFinite(o.end);
    const start = hasStart ? Math.max(0, Math.round((o.start as number) * 1000)) : 0;
    const end = hasEnd ? Math.max(start, Math.round((o.end as number) * 1000)) : start;
    if (tokens.length < maxTokens) tokens.push({ text: o.text.slice(0, 200), start, end });
    const trimmed = o.text.trim();
    if (!trimmed) continue;
    if (opts.requireTiming) requireSpeechTiming(o.start, o.end, 1000);
    segments.push({ text: trimmed, startMs: start, endMs: end, timed: hasEnd });
  }
  if (opts.requireTiming && segments.length === 0) throw new Error("The recording needs timestamped speech.");
  const fullText = typeof answer?.text === "string" ? answer.text.trim() : "";
  if (tokens.length === 0 && fullText !== "") {
    for (let i = 0; i < fullText.length && tokens.length < maxTokens; i += 200) {
      tokens.push({ text: fullText.slice(i, i + 200), start: 0, end: 0 });
    }
  }
  const seconds = positive(asObject(answer?.usage)?.seconds) ?? positive(answer?.duration);
  return finishTranscription(
    provider,
    currentModel,
    fullText || segments.map((s) => s.text).join(" "),
    tokens,
    segments,
    seconds && Math.round(seconds * 1000),
    segments.reduce((m, s) => Math.max(m, s.endMs), 0),
    seconds,
    usageOf(rawAnswer, capturedId),
  );
}

export async function transcribeSoniox(opts: SonioxTranscriptionOptions): Promise<TranscriptionResult> {
  opts.signal?.throwIfAborted();
  const provider = "Soniox";
  const fetcher = opts.fetcher ?? fetch;
  const base = (opts.base ?? "https://api.soniox.com").replace(/\/+$/, "");
  const auth = { authorization: `Bearer ${opts.key}` };
  const currentModel = (opts.model !== undefined ? readLive(opts.model) : "") || SONIOX_ASYNC_MODEL;
  const langs = opts.langs && opts.langs.length > 0 ? opts.langs : ["en", "zh"];
  const maxTokens = opts.maxTokens ?? MAX_TRANSCRIPTION_TOKENS;
  const speakerMax = opts.speakerMaxChars ?? 8;
  const reqTimeout = opts.requestTimeoutMs ?? SONIOX_REQUEST_TIMEOUT_MS;
  const ask = (path: string, init: RequestInit, ms = reqTimeout, report?: ReportTranscription) =>
    speechFetch(provider, fetcher, `${base}${path}`, init, ms, opts.signal).then((res) =>
      report ? mediaJson(provider, res, report) : providerJson(provider, res),
    );
  const form = multipartAudio(opts.audio, opts.mime, { fileName: opts.fileName });
  const uploadInit: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { ...auth, "content-type": form.type, "content-length": String(form.length) },
    body: form.body,
    duplex: "half",
  };
  const uploaded = asObject(await ask("/v1/files", uploadInit, opts.uploadTimeoutMs ?? SONIOX_UPLOAD_TIMEOUT_MS));
  const fileId = String(uploaded?.id ?? "").trim();
  if (!fileId) throw new ProviderError(provider, 502, "no file id");

  let jobId = "";
  try {
    opts.signal?.throwIfAborted();
    let capturedId: string | null | undefined;
    const body = JSON.stringify({
      model: currentModel,
      file_id: fileId,
      language_hints: langs,
      enable_speaker_diarization: opts.diarization ?? true,
    });
    const createdRaw = await ask(
      "/v1/transcriptions",
      { method: "POST", headers: { ...auth, "content-type": "application/json" }, body },
      reqTimeout,
      (ans, reqId) => {
        capturedId = reqId;
        opts.report?.(ans, reqId);
      },
    );
    jobId = String(asObject(createdRaw)?.id ?? "").trim();
    if (!jobId) throw new ProviderError(provider, 502, "no transcription id");

    const started = Date.now();
    let attempts = 0;
    let finalJob: Record<string, unknown> | undefined;
    for (;;) {
      const job = asObject(await ask(`/v1/transcriptions/${jobId}`, { headers: auth }));
      if (job?.status === "completed") {
        finalJob = job;
        opts.report?.(job, jobId);
        break;
      }
      if (job?.status === "failed" || job?.status === "error") {
        opts.report?.(job, jobId);
        throw new ProviderError(provider, 502, String(job.error_message ?? "the transcription failed"));
      }
      attempts += 1;
      const waitLimit = opts.waitMs !== undefined ? readLive(opts.waitMs) : SONIOX_DEFAULT_WAIT_MS;
      const attemptLimit = opts.maxAttempts ?? (opts.pollMs === undefined ? 600 : undefined);
      if (Date.now() - started > waitLimit || (attemptLimit !== undefined && attempts > attemptLimit)) {
        throw new ProviderError(provider, 504, "the transcription took too long");
      }
      await speechSleep(
        opts.pollMs !== undefined ? readLive(opts.pollMs) : attempts <= 2 ? 25 : attempts <= 10 ? 150 : 1_000,
        opts.signal,
        opts.sleep,
      );
    }

    const transcript = asObject(
      await ask(`/v1/transcriptions/${jobId}/transcript`, { headers: auth }, opts.transcriptTimeoutMs ?? SONIOX_TRANSCRIPT_TIMEOUT_MS),
    );
    opts.signal?.throwIfAborted();
    const tokens: TranscriptionToken[] = [];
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
      const start = int(o.start_ms);
      const token: TranscriptionToken = { text: o.text.slice(0, 200), start, end: Math.max(start, int(o.end_ms)) };
      if (o.speaker !== undefined && o.speaker !== null) token.speaker = String(o.speaker).slice(0, speakerMax);
      tokens.push(token);
      if (tokens.length >= maxTokens) break;
    }
    if (opts.requireTiming && !tokens.length) throw new Error("The recording needs timestamped speech.");
    const segments: TranscriptionSegment[] = [];
    for (const tok of tokens) {
      const prev = segments.at(-1);
      if (prev && prev.speaker === tok.speaker && tok.start - prev.endMs <= 800 && (prev.text + tok.text).length <= 240) {
        segments[segments.length - 1] = { ...prev, text: prev.text + tok.text, endMs: Math.max(prev.endMs, tok.end) };
      } else {
        segments.push({
          text: tok.text,
          startMs: tok.start,
          endMs: tok.end,
          timed: true,
          ...(tok.speaker ? { speaker: tok.speaker } : {}),
        });
      }
    }
    const jobDurationMs = positive(finalJob?.audio_duration_ms);
    return finishTranscription(
      provider,
      currentModel,
      tokens
        .map((t) => t.text)
        .join("")
        .trim(),
      tokens,
      segments,
      jobDurationMs,
      tokens.reduce((m, t) => Math.max(m, t.end), 0),
      jobDurationMs ? jobDurationMs / 1000 : positive(asObject(finalJob?.usage)?.seconds),
      { ...usageOf(createdRaw, capturedId), ...usageOf(finalJob, jobId) },
    );
  } finally {
    const gone = (path: string) =>
      timedFetch(provider, fetcher, `${base}${path}`, { method: "DELETE", headers: auth }, SONIOX_CLEANUP_TIMEOUT_MS).catch(
        () => undefined,
      );
    if (jobId) await gone(`/v1/transcriptions/${jobId}`);
    await gone(`/v1/files/${fileId}`);
  }
}

export async function transcribeSpeech(opts: SpeechTranscriptionOptions): Promise<TranscriptionResult> {
  const providerId = opts.target.provider.toLowerCase();
  if (providerId === "soniox") {
    return transcribeSoniox({ ...opts, model: opts.target.model || SONIOX_ASYNC_MODEL });
  }
  if (providerId === "openai" || providerId === "groq") {
    const openai = providerId === "openai";
    return transcribeWhisper({
      ...opts,
      provider: openai ? "OpenAI" : "Groq",
      base: opts.base ?? (openai ? "https://api.openai.com/v1" : "https://api.groq.com/openai/v1"),
      model: opts.target.model || (openai ? "gpt-4o-mini-transcribe" : "whisper-large-v3-turbo"),
      timeoutMs: opts.timeoutMs ?? opts.waitMs,
    });
  }
  throw new SvcFailure("bad", `Unsupported transcription provider: ${opts.target.provider}`);
}
