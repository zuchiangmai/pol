import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/stt";
import type {} from "@pol/host";
import type {} from "@pol/host/quota";
import {
  asArray,
  asFailure,
  asObject,
  bearerProber,
  CityServiceHub,
  int,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Prober,
  type Provider,
  ProviderError,
  probeMsField,
  provider,
  providerJson,
  resolveSttChain,
  SvcFailure,
  timedFetch,
  type Who,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import type { Context } from "cordis";

export const name = "stt";
export const inject = ["svc", "cities", "records", "quota"];

export interface Config {
  readonly base: string;
  readonly model: string;
  readonly keyEnv: string;
  readonly who: Who;
  /** The languages the provider listens for when a call names none. */
  readonly langs: readonly string[];
  /** Seconds of audio a person may have transcribed a UTC day before grants; a coordinator may change it in 额度. */
  readonly secondsPerDay: number;
  /** Seconds of audio the whole city may have transcribed a UTC day. */
  readonly citySecondsPerDay: number;
  /** What a second of audio costs at the provider, in micro-dollars: Soniox's async list price. */
  readonly microsPerSecond: number;
  /** Seconds counted for a recording whose provider gave no times. */
  readonly untimedSeconds: number;
  /** Recordings being transcribed at once for the whole city. */
  readonly running: number;
  /** The largest recording, in bytes. */
  readonly maxBytes: number;
  /** How long one recording may take at the provider. */
  readonly waitMs: number;
  readonly pollMs: number;
  /** How long a finished job's text is kept for `get`. */
  readonly keepMs: number;
  /** How often the host asks Soniox about the key on its own; 0: only when a coordinator asks. */
  readonly probeMs: number;
}

export const Config = fields<Config>({
  base: field.string("https://api.soniox.com"),
  model: field.string("stt-async-v5"),
  keyEnv: field.string("SONIOX_API_KEY"),
  who: whoField("resident"),
  langs: field.strings(["zh", "en"]),
  secondsPerDay: field.integer(0, 100_000_000, 3_600),
  citySecondsPerDay: field.integer(0, 1_000_000_000, 36_000),
  microsPerSecond: field.integer(0, 1_000_000, 28),
  untimedSeconds: field.integer(1, 86_400, 60),
  running: field.integer(1, 100, 4),
  maxBytes: field.integer(1, 2_000_000_000, 100 * 1024 * 1024),
  waitMs: field.integer(1_000, 86_400_000, 1_800_000),
  pollMs: field.integer(10, 60_000, 3_000),
  keepMs: field.integer(1_000, 7 * 86_400_000, 6 * 3_600_000),
  probeMs: probeMsField(),
});

export interface Token {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

/** A recording to send: how large it is, and its bytes as a stream, read once. */
export interface Audio {
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

/** A recording the host holds, opened: closed once it is sent or turned down. */
export interface HeldAudio extends Audio {
  close(): Promise<void>;
}

/** Bytes a call carried, as a recording. */
export function audioOf(bytes: Uint8Array): HeldAudio {
  return { size: bytes.length, stream: () => new Blob([bytes.slice()]).stream(), close: async () => {} };
}

/**
 * A blob file the host opened, as a recording: read from the start when it is sent, closed once. The open handle
 * keeps the bytes readable even if the blob is discarded meanwhile.
 */
export function fileAudio(held: { readonly size: number; readonly file: FileHandle }): HeldAudio {
  let closed = false;
  return {
    size: held.size,
    stream: () => Readable.toWeb(held.file.createReadStream({ autoClose: false, start: 0 })) as ReadableStream<Uint8Array>,
    async close() {
      if (closed) return;
      closed = true;
      await held.file.close();
    },
  };
}

/** Who does the work: one recording to tokens. Throws ProviderError when the provider says no. */
export interface Transcriber {
  readonly provider: string;
  readonly model: string;
  transcribe(audio: Audio, mime: string, langs: readonly string[], key: string): Promise<Token[]>;
}

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/**
 * One file as multipart/form-data, streamed: the part's head, the recording, the closing line. Its length is known
 * beforehand, so it is sent with Content-Length, as a form with a Blob is.
 */
export function multipartFile(audio: Audio, mime: string): { body: ReadableStream<Uint8Array>; type: string; length: number } {
  const boundary = `pol-${randomBytes(12).toString("hex")}`;
  const type = MIME.test(mime) ? mime : "application/octet-stream";
  const head = new TextEncoder().encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording"\r\nContent-Type: ${type}\r\n\r\n`,
  );
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(head);
    },
    async pull(c) {
      if (done) return;
      reader ??= audio.stream().getReader();
      const next = await reader.read();
      if (next.done) {
        done = true;
        c.enqueue(tail);
        c.close();
      } else c.enqueue(next.value);
    },
    async cancel(why) {
      await reader?.cancel(why);
    },
  });
  return { body, type: `multipart/form-data; boundary=${boundary}`, length: head.length + audio.size + tail.length };
}

const MAX_TOKENS = 60_000;

/** Soniox's asynchronous transcription, as V0.2 used it: upload, transcribe, wait, read, delete. */
export function soniox(
  base: string,
  model: string,
  opts: { waitMs: number; pollMs: number; fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void> },
): Transcriber {
  const provider = "Soniox";
  const fetcher = opts.fetcher ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = (path: string) => `${base.replace(/\/$/, "")}${path}`;
  const auth = (key: string) => ({ authorization: `Bearer ${key}` });
  return {
    provider,
    model,
    async transcribe(audio, mime, langs, key) {
      const form = multipartFile(audio, mime);
      const upload: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: { ...auth(key), "content-type": form.type, "content-length": String(form.length) },
        body: form.body,
        duplex: "half",
      };
      const file = asObject(await providerJson(provider, await timedFetch(provider, fetcher, url("/v1/files"), upload, 180_000)));
      const fileId = String(file?.id ?? "");
      if (!fileId) throw new ProviderError(provider, 502, "no file id");
      let jobId = "";
      try {
        const created = asObject(
          await providerJson(
            provider,
            await timedFetch(
              provider,
              fetcher,
              url("/v1/transcriptions"),
              {
                method: "POST",
                headers: { ...auth(key), "content-type": "application/json" },
                body: JSON.stringify({ model, file_id: fileId, language_hints: langs, enable_speaker_diarization: true }),
              },
              30_000,
            ),
          ),
        );
        jobId = String(created?.id ?? "");
        if (!jobId) throw new ProviderError(provider, 502, "no transcription id");
        const until = Date.now() + opts.waitMs;
        for (;;) {
          const job = asObject(
            await providerJson(
              provider,
              await timedFetch(provider, fetcher, url(`/v1/transcriptions/${jobId}`), { headers: auth(key) }, 30_000),
            ),
          );
          if (job?.status === "completed") break;
          if (job?.status === "error") throw new ProviderError(provider, 502, String(job.error_message ?? "the transcription failed"));
          if (Date.now() > until) throw new ProviderError(provider, 504, "the transcription took too long");
          await sleep(opts.pollMs);
        }
        const transcript = asObject(
          await providerJson(
            provider,
            await timedFetch(provider, fetcher, url(`/v1/transcriptions/${jobId}/transcript`), { headers: auth(key) }, 120_000),
          ),
        );
        const tokens: Token[] = [];
        for (const t of asArray(transcript?.tokens) ?? []) {
          const o = asObject(t);
          if (!o || typeof o.text !== "string" || o.translation_status === "translation") continue;
          const token: Token = { text: o.text.slice(0, 200), start: int(o.start_ms), end: int(o.end_ms) };
          if (o.speaker !== undefined && o.speaker !== null) token.speaker = String(o.speaker).slice(0, 4);
          tokens.push(token);
          if (tokens.length >= MAX_TOKENS) break;
        }
        return tokens;
      } finally {
        const gone = (path: string) =>
          timedFetch(provider, fetcher, url(path), { method: "DELETE", headers: auth(key) }, 10_000).catch(() => {});
        if (jobId) await gone(`/v1/transcriptions/${jobId}`);
        await gone(`/v1/files/${fileId}`);
      }
    },
  };
}

function audioExtOf(mime: string): string {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (base) {
    case "audio/mpeg":
    case "audio/mp3":
      return "mp3";
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return "m4a";
    case "audio/wav":
    case "audio/x-wav":
    case "audio/wave":
      return "wav";
    case "audio/ogg":
      return "ogg";
    case "audio/flac":
    case "audio/x-flac":
      return "flac";
    default:
      return "webm";
  }
}

function multipartWhisper(
  audio: Audio,
  mime: string,
  extraFields: Readonly<Record<string, string>>,
): { body: ReadableStream<Uint8Array>; type: string; length: number } {
  const boundary = `pol-${randomBytes(12).toString("hex")}`;
  const type = MIME.test(mime) ? mime : "application/octet-stream";
  const ext = audioExtOf(type);
  const enc = new TextEncoder();
  const fieldChunks = Object.entries(extraFields)
    .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join("");
  const head = enc.encode(
    `${fieldChunks}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.${ext}"\r\nContent-Type: ${type}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let done = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(head);
    },
    async pull(c) {
      if (done) return;
      reader ??= audio.stream().getReader();
      const next = await reader.read();
      if (next.done) {
        done = true;
        c.enqueue(tail);
        c.close();
      } else c.enqueue(next.value);
    },
    async cancel(why) {
      await reader?.cancel(why);
    },
  });
  return { body, type: `multipart/form-data; boundary=${boundary}`, length: head.length + audio.size + tail.length };
}

/** OpenAI/Groq-compatible synchronous Whisper `/audio/transcriptions` driver. */
export function whisper(providerName: string, base: string, model: string, opts: { waitMs: number; fetcher?: typeof fetch }): Transcriber {
  const fetcher = opts.fetcher ?? fetch;
  const endpoint = `${base.replace(/\/$/, "")}/audio/transcriptions`;
  const wantsVerbose = model.startsWith("whisper-");
  return {
    provider: providerName,
    model,
    async transcribe(audio, mime, langs, key) {
      const fields: Record<string, string> = {
        model,
        response_format: wantsVerbose ? "verbose_json" : "json",
        ...(langs.length === 1 && langs[0] && /^[a-z]{2,3}$/i.test(langs[0]) ? { language: langs[0].toLowerCase() } : {}),
      };
      const form = multipartWhisper(audio, mime, fields);
      const req: RequestInit & { duplex: "half" } = {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": form.type,
          "content-length": String(form.length),
        },
        body: form.body,
        duplex: "half",
      };
      const answer = asObject(await providerJson(providerName, await timedFetch(providerName, fetcher, endpoint, req, opts.waitMs)));
      const rawSegments = asArray(answer?.segments);
      if (rawSegments && rawSegments.length > 0) {
        const tokens: Token[] = [];
        for (const seg of rawSegments) {
          const o = asObject(seg);
          if (!o || typeof o.text !== "string") continue;
          const start = typeof o.start === "number" && Number.isFinite(o.start) ? Math.max(0, Math.round(o.start * 1000)) : 0;
          const end = typeof o.end === "number" && Number.isFinite(o.end) ? Math.max(start, Math.round(o.end * 1000)) : start;
          tokens.push({ text: o.text.slice(0, 200), start, end });
          if (tokens.length >= MAX_TOKENS) break;
        }
        if (tokens.length > 0) return tokens;
      }
      const text = typeof answer?.text === "string" ? answer.text.trim() : "";
      if (text === "") return [];
      const tokens: Token[] = [];
      for (let i = 0; i < text.length && tokens.length < MAX_TOKENS; i += 200) {
        tokens.push({ text: text.slice(i, i + 200), start: 0, end: 0 });
      }
      return tokens;
    },
  };
}

/** Soniox's list of models (GET <base>/v1/models): a 2xx says the key works; Soniox tells no balance there. */
export function sonioxProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("Soniox", `${base.replace(/\/$/, "")}/v1/models`, fetcher);
}

interface Job {
  asker: string;
  done: boolean;
  failed?: string;
  tokens?: Token[];
  at: number;
}

export interface SttOptions {
  config: Config;
  keys: KeyState;
  /** Optional unified multi-provider hub backing routed STT backends (Soniox / OpenAI / Groq). */
  hub?: CityServiceHub;
  transcriber: Transcriber;
  /** A blob the host holds, opened and not read yet; undefined when it holds none. */
  open(cid: Cid): Promise<HeldAudio | undefined>;
  /** The person's and the city's seconds of the day, in the city's quota ledger. */
  meter: Meter;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  /** Where the city's own key is kept; without one, the `key` call is refused. */
  store?: KeyStore;
  /** Asks the provider about the key in use (svc-kit.ts KeyProbe). */
  probe?: () => Promise<void>;
  /** Says who changed the city's key, for the city's log. */
  noted?: (by: string, on: boolean) => void;
}

/** Seconds of audio a transcript covers: the end of its last token, rounded up; `untimed` when the provider gave no times. */
export function secondsOf(tokens: readonly Token[], untimed: number): number {
  let end = 0;
  for (const t of tokens) end = Math.max(end, t.end);
  return end > 0 ? Math.ceil(end / 1000) : untimed;
}

/** The meter of the stt service: seconds of audio a day, for a person and for the city. */
export function sttMeter(config: Config): MeterSpec {
  return {
    service: name,
    id: "audio",
    label: "Transcription",
    unit: "seconds",
    window: "day",
    perPerson: config.secondsPerDay,
    perCity: config.citySecondsPerDay,
    costMicrosPerUnit: config.microsPerSecond,
  };
}

/** The text of a list of tokens: the pieces joined, as the provider spaced them. */
export function textOf(tokens: readonly Token[]): string {
  return tokens
    .map((t) => t.text)
    .join("")
    .trim();
}

/** The stt service as a provider for zu-svc. `idle()` resolves when no work is running, for tests. */
export function sttProvider(opts: SttOptions): Provider & { idle(): Promise<void> } {
  const { config, keys, hub, transcriber, is } = opts;
  const now = opts.now ?? Date.now;
  const jobs = new Map<string, Job>();
  const work = new Set<Promise<void>>();
  const routedTarget = () => (hub ? resolveSttChain(hub.routes(), (p) => hub.hasUsableKey(p))[0] : undefined);
  const hasSttKey = (): boolean => keys.key !== undefined || routedTarget() !== undefined;

  const prune = () => {
    for (const [id, job] of jobs) if (job.done && now() - job.at > config.keepMs) jobs.delete(id);
  };
  const runningFor = (asker: string) => [...jobs.values()].some((j) => j.asker === asker && !j.done);
  const running = () => [...jobs.values()].filter((j) => !j.done).length;

  const calls = provider(
    description,
    {
      ...keyCalls({
        service: "stt",
        keys,
        store: opts.store,
        provider: transcriber.provider,
        model: transcriber.model,
        is,
        ...(opts.probe ? { probe: opts.probe } : {}),
        ...(opts.noted ? { noted: opts.noted } : {}),
      }),
      async get(input, ctx) {
        const asker = ctx.asker ?? "";
        prune();
        const job = jobs.get(input.job);
        if (!job || job.asker !== asker) throw new SvcFailure("gone");
        if (!job.done) return { done: false };
        if (job.failed !== undefined) return { done: true, failed: job.failed };
        const tokens = job.tokens ?? [];
        return { done: true, text: textOf(tokens), tokens };
      },
      async start(input, ctx) {
        const asker = ctx.asker ?? "";
        prune();
        const activeTarget = routedTarget();
        const usesPrimarySoniox = activeTarget === undefined || activeTarget.provider === "soniox";
        const key = activeTarget !== undefined ? (hub?.keyOf(activeTarget.provider) ?? "") : keys.need(transcriber.provider);
        if (key === "") throw new SvcFailure("busy", `no key for ${transcriber.provider}`);
        const ref = input.ref instanceof Cid ? input.ref : undefined;
        const bytes = ref === undefined && input.audio instanceof Uint8Array ? input.audio : undefined;
        if (ref === undefined && bytes === undefined) throw new SvcFailure("bad", "give ref or audio");
        if (ref !== undefined && ref.codec !== RAW) throw new SvcFailure("bad", "ref is the CID of a blob");
        const big = (): SvcFailure => new SvcFailure("big", `a recording is at most ${config.maxBytes} bytes`);
        if (bytes !== undefined && bytes.length === 0) throw new SvcFailure("bad", "the recording is empty");
        if (bytes !== undefined && bytes.length > config.maxBytes) throw big();
        if (runningFor(asker)) throw new SvcFailure("busy", "your last recording is still being transcribed; wait for it");
        if (running() >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        opts.meter.check(asker, 1);

        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, at: now() };
        jobs.set(id, job);
        let audio: HeldAudio | undefined;
        try {
          audio = bytes !== undefined ? audioOf(bytes) : ref !== undefined ? await opts.open(ref) : undefined;
          if (!audio) throw new SvcFailure("gone");
          if (audio.size === 0) throw new SvcFailure("bad", "the recording is empty");
          if (audio.size > config.maxBytes) throw big();
        } catch (err) {
          jobs.delete(id);
          await audio?.close();
          throw err;
        }
        const sent = audio;
        const langs = typeof input.lang === "string" && input.lang !== "" ? [input.lang] : config.langs;
        const mime = typeof input.mime === "string" && input.mime !== "" ? input.mime : "application/octet-stream";
        const task = transcriber
          .transcribe(sent, mime, langs, key)
          .then(
            (tokens) => {
              if (usesPrimarySoniox) keys.worked();
              job.tokens = tokens;
              opts.meter.add(asker, secondsOf(tokens, config.untimedSeconds));
            },
            (err: unknown) => {
              job.failed = asFailure(err, usesPrimarySoniox ? keys : undefined).message;
            },
          )
          .finally(async () => {
            await sent.close().catch(() => {});
            job.done = true;
            job.at = now();
            work.delete(task);
          });
        work.add(task);
        return { job: id };
      },
    },
    (asker) => (!hasSttKey() ? is(asker, "coordinator") : is(asker, config.who)),
    keyWards(is),
  );
  return {
    ...calls,
    async idle() {
      await Promise.all([...work]);
    },
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const meter = ctx.quota.meter(sttMeter(config));
  const { keys, store, probe } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: sonioxProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city });
  hub.bindContext(ctx);
  const dynamicTranscriber: Transcriber = {
    get provider() {
      const target = resolveSttChain(hub.routes(), (p) => hub.hasUsableKey(p))[0] ?? hub.routes().stt;
      return target.provider === "groq" ? "Groq" : target.provider === "openai" ? "OpenAI" : "Soniox";
    },
    get model() {
      const target = resolveSttChain(hub.routes(), (p) => hub.hasUsableKey(p))[0] ?? hub.routes().stt;
      return target.model || config.model;
    },
    async transcribe(audio, mime, langs, fallbackKey) {
      const target = resolveSttChain(hub.routes(), (p) => hub.hasUsableKey(p))[0] ?? hub.routes().stt;
      if (target.provider === "openai") {
        const key = hub.keyOf("openai") ?? fallbackKey;
        return whisper("OpenAI", "https://api.openai.com/v1", target.model || "gpt-4o-mini-transcribe", {
          waitMs: config.waitMs,
        }).transcribe(audio, mime, langs, key);
      }
      if (target.provider === "groq") {
        const key = hub.keyOf("groq") ?? fallbackKey;
        return whisper("Groq", "https://api.groq.com/openai/v1", target.model || "whisper-large-v3-turbo", {
          waitMs: config.waitMs,
        }).transcribe(audio, mime, langs, key);
      }
      const model = target.provider === "soniox" ? target.model : config.model;
      const key = hub.keyOf("soniox") ?? fallbackKey;
      return soniox(config.base, model, { waitMs: config.waitMs, pollMs: config.pollMs }).transcribe(audio, mime, langs, key);
    },
  };
  ctx.svc.provide(
    city,
    sttProvider({
      config,
      keys,
      hub,
      transcriber: dynamicTranscriber,
      async open(cid) {
        const held = await ctx.records.openBlob(cid);
        return held && fileAudio(held);
      },
      meter,
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    }),
  );
}

export { description };
