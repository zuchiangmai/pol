import type { FileHandle } from "node:fs/promises";
import { type Live, readLive } from "@pol/boot/config";
import type { AiReceipt } from "./ai-budget.ts";
import { type AiBilling, AiPreflightError, type AiQuote, billingAttempt, ChargedFailure, runBillable } from "./ai-execution.ts";
import { type ModelTarget, resolveArtChain } from "./catalog.ts";
import { SvcFailure } from "./provider.ts";
import type { CityServiceHub } from "./router.ts";
import { asArray, asObject, ProviderError, providerJson, timedFetch } from "./svc-kit.ts";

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

function usageOf(answer: unknown, requestId?: string | null) {
  const data = asObject(answer);
  const usage = asObject(data?.usage) ?? asObject(asObject(data?.error)?.usage);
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
        ...(openai
          ? { safety_identifier: request.user }
          : { aspect_ratio: request.aspect, resolution: opts.resolution ?? "1K", response_format: "b64_json", user: request.user }),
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
  const flare = target.provider === "openai" && /^gpt-image-2\.5-(flare|sunburst)(-2026-09-08)?$/.test(target.model);
  const ceiling = gemini ? Math.max(GEMINI_IMAGE_CEILING, configured ?? 0) : configured;
  const spec = target.provider === "openai" ? "auto" : `${resolution}/${opts.request.aspect}`;
  const rates = gemini ? "0.3/30" : flare ? "5/30" : "unknown";
  const quote: AiQuote = {
    provider: target.provider,
    model: target.model,
    ceiling,
    price: `image:${spec}:micros/token=${rates}:unit=${configured ?? "unknown"}`,
  };
  function receipt(usage: ReturnType<typeof usageOf>, units: number, succeeded: boolean): AiReceipt | undefined {
    if (usage.cost !== undefined) return { ...usage, cost: usage.cost, source: "provider", units };
    if ((gemini || flare) && usage.input !== undefined && usage.output !== undefined) {
      const cost = Math.round(usage.input * (gemini ? 0.3 : 5) + usage.output * 30);
      return { ...usage, cost, source: "catalog", units, estimated: true };
    }
    if (succeeded && configured) return { ...usage, cost: configured * units, source: "configured", units, estimated: true };
    return undefined;
  }
  return { quote, receipt };
}

export function imageTargets(hub: CityServiceHub): ModelTarget[] {
  return resolveArtChain(hub.routes(), (p) => (p === "openai" || p === "openrouter") && hub.hasUsableKey(p));
}

export async function drawCityImage(opts: CityImageOptions): Promise<GeneratedImage> {
  const { driver, hub, request } = opts;
  const targets = driver ? [{ provider: driver.provider.toLowerCase(), model: driver.model }] : hub ? imageTargets(hub) : [];
  if (!targets.length && opts.key) targets.push({ provider: "openrouter", model: opts.model ?? "google/gemini-2.5-flash-image" });
  const billing = opts.billing && billingAttempt(opts.billing);
  let last: unknown;
  for (const target of targets) {
    const key = driver ? opts.key : (hub?.keyOf(target.provider) ?? (target.provider === "openrouter" ? opts.key : undefined));
    if (!key) continue;
    const { quote, receipt } = imageQuote(target, opts);
    let usage: ReturnType<typeof usageOf> = {};
    let units = 0;
    const report: ReportMediaUsage = (answer, id) => {
      usage = usageOf(answer, id);
      units = asArray(asObject(answer)?.data)?.length ?? 0;
    };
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
            const charged = receipt(usage, units, false);
            if (charged && err instanceof ProviderError && !(err instanceof ChargedFailure)) throw new ChargedFailure(err, charged);
            throw err;
          }
        },
        () => receipt(usage, units || 1, true),
      );
    } catch (err) {
      if (!retryMedia(err)) throw err;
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
