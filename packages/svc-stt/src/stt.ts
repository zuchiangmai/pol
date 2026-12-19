import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/stt";
import type {} from "@pol/host";
import type {} from "@pol/host/quota";
import {
  type AiBudget,
  type AudioInput,
  asFailure,
  bearerProber,
  billingAttempt,
  CityServiceHub,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  type ModelTarget,
  multipartAudio,
  operatedCity,
  type Prober,
  type Provider,
  probeMsField,
  provider,
  type ReportTranscription,
  resolveSttChain,
  retryMedia,
  runTranscription,
  SONIOX_ASYNC_MODEL,
  SvcFailure,
  startMedia,
  transcribeSoniox,
  transcribeWhisper,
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
  readonly model: Volatile<string>;
  readonly keyEnv: string;
  readonly who: Volatile<Who>;
  readonly langs: Volatile<readonly string[]>;
  readonly secondsPerDay: Volatile<number>;
  readonly citySecondsPerDay: Volatile<number>;
  readonly microsPerSecond: Volatile<number>;
  readonly untimedSeconds: Volatile<number>;
  readonly running: Volatile<number>;
  readonly maxBytes: Volatile<number>;
  readonly waitMs: Volatile<number>;
  readonly pollMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
  readonly probeMs: Volatile<number>;
}

export const Config = fields<Config>({
  base: field.string("https://api.soniox.com"),
  model: field.volatile(field.string(SONIOX_ASYNC_MODEL)),
  keyEnv: field.string("SONIOX_API_KEY"),
  who: field.volatile(whoField("resident")),
  langs: field.volatile(field.strings(["zh", "en"])),
  secondsPerDay: field.volatile(field.integer(0, 100_000_000, 3_600)),
  citySecondsPerDay: field.volatile(field.integer(0, 1_000_000_000, 36_000)),
  microsPerSecond: field.volatile(field.integer(0, 1_000_000, 28)),
  untimedSeconds: field.volatile(field.integer(1, 86_400, 60)),
  running: field.volatile(field.integer(1, 100, 4)),
  maxBytes: field.volatile(field.integer(1, 2_000_000_000, 100 * 1024 * 1024)),
  waitMs: field.volatile(field.integer(1_000, 86_400_000, 1_800_000)),
  pollMs: field.volatile(field.integer(10, 60_000, 3_000)),
  keepMs: field.volatile(field.integer(1_000, 7 * 86_400_000, 6 * 3_600_000)),
  probeMs: field.volatile(probeMsField()),
});

export interface Token {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface Audio {
  readonly size: number;
  stream(): ReadableStream<Uint8Array>;
}

export interface HeldAudio extends Audio {
  readonly source?: AudioInput;
  close(): Promise<void>;
}

export function audioOf(bytes: Uint8Array): HeldAudio {
  return { size: bytes.length, source: bytes, stream: () => new Blob([bytes.slice()]).stream(), close: async () => {} };
}

export function fileAudio(held: { readonly size: number; readonly file: FileHandle }): HeldAudio {
  let closed = false;
  return {
    size: held.size,
    source: held,
    stream: () => Readable.toWeb(held.file.createReadStream({ autoClose: false, start: 0 })) as ReadableStream<Uint8Array>,
    async close() {
      if (closed) return;
      closed = true;
      await held.file.close();
    },
  };
}

export interface Transcriber {
  readonly provider: string;
  readonly model: string;
  transcribe(audio: Audio, mime: string, langs: readonly string[], key: string, report?: ReportTranscription): Promise<Token[]>;
}

export function multipartFile(audio: Audio, mime: string): { body: ReadableStream<Uint8Array>; type: string; length: number } {
  return multipartAudio(audio, mime);
}

export function soniox(
  base: string,
  model: Live<string>,
  opts: { waitMs: Live<number>; pollMs: Live<number>; fetcher?: typeof fetch; sleep?: (ms: number) => Promise<void> },
): Transcriber {
  return {
    provider: "Soniox",
    get model() {
      return readLive(model);
    },
    transcribe: async (audio, mime, langs, key, report) =>
      (
        await transcribeSoniox({
          base,
          model,
          key,
          audio,
          mime,
          langs,
          speakerMaxChars: 4,
          waitMs: opts.waitMs,
          pollMs: opts.pollMs,
          fetcher: opts.fetcher,
          sleep: opts.sleep,
          report,
        })
      ).tokens,
  };
}

export function whisper(
  providerName: string,
  base: string,
  model: Live<string>,
  opts: { waitMs: Live<number>; fetcher?: typeof fetch },
): Transcriber {
  return {
    provider: providerName,
    get model() {
      return readLive(model);
    },
    transcribe: async (audio, mime, langs, key, report) =>
      (
        await transcribeWhisper({
          provider: providerName,
          base,
          model,
          key,
          audio,
          mime,
          langs,
          timeoutMs: opts.waitMs,
          fetcher: opts.fetcher,
          report,
        })
      ).tokens,
  };
}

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
  config: LiveFields<Config>;
  keys: KeyState;
  hub?: CityServiceHub;
  transcriber?: Transcriber;
  ledger?: AiBudget | undefined;
  open(cid: Cid): Promise<HeldAudio | undefined>;
  meter: Meter;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  store?: KeyStore;
  probe?: () => Promise<void>;
  noted?: (by: string, on: boolean) => void;
}

export function secondsOf(tokens: readonly Token[], untimed: number): number {
  let end = 0;
  for (const t of tokens) end = Math.max(end, t.end);
  return end > 0 ? Math.ceil(end / 1000) : untimed;
}

export function sttMeter(config: LiveFields<Config>): MeterSpec {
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

export function textOf(tokens: readonly Token[]): string {
  return tokens
    .map((t) => t.text)
    .join("")
    .trim();
}

export function sttProvider(opts: SttOptions): Provider & { idle(): Promise<void> } {
  const { config, keys, hub, transcriber, is } = opts;
  const now = opts.now ?? Date.now;
  const jobs = new Map<string, Job>();
  const work = new Set<Promise<void>>();
  const routes = () => (hub ? resolveSttChain(hub.routes(), (p) => ["soniox", "groq", "openai"].includes(p) && hub.hasUsableKey(p)) : []);
  const hasSttKey = (): boolean => keys.key !== undefined || routes().length > 0;
  const driver = (target: ModelTarget): Transcriber => {
    if (transcriber) return transcriber;
    const transport = { waitMs: config.waitMs, fetcher: hub?.fetcher ?? fetch };
    if (target.provider === "openai") return whisper("OpenAI", "https://api.openai.com/v1", target.model, transport);
    if (target.provider === "groq") return whisper("Groq", "https://api.groq.com/openai/v1", target.model, transport);
    return soniox(config.base, target.model, { ...transport, pollMs: config.pollMs });
  };
  const primary = () => driver(routes()[0] ?? { provider: "soniox", model: readLive(config.model) });

  const prune = () => {
    const keepMs = readLive(config.keepMs);
    for (const [id, job] of jobs) if (job.done && now() - job.at > keepMs) jobs.delete(id);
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
        get provider() {
          return primary().provider;
        },
        model: () => primary().model,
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
        const payer = opts.ledger?.servicePayer(asker) ?? asker;
        const chain = routes();
        const activeTarget = chain[0];
        const key = activeTarget ? hub?.keyOf(activeTarget.provider) : keys.need(primary().provider);
        if (!key) throw new SvcFailure("busy", "Transcription is unavailable.");
        const ref = input.ref instanceof Cid ? input.ref : undefined;
        const bytes = ref === undefined && input.audio instanceof Uint8Array ? input.audio : undefined;
        if (ref === undefined && bytes === undefined) throw new SvcFailure("bad", "give ref or audio");
        if (ref !== undefined && ref.codec !== RAW) throw new SvcFailure("bad", "ref is the CID of a blob");
        const maxBytes = readLive(config.maxBytes);
        const big = (): SvcFailure => new SvcFailure("big", `a recording is at most ${maxBytes} bytes`);
        if (bytes !== undefined && bytes.length === 0) throw new SvcFailure("bad", "the recording is empty");
        if (bytes !== undefined && bytes.length > maxBytes) throw big();
        if (runningFor(asker)) throw new SvcFailure("busy", "your last recording is still being transcribed; wait for it");
        if (running() >= readLive(config.running)) throw new SvcFailure("busy", "this service is busy; try again shortly");
        opts.meter.check(asker, 1);

        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, at: now() };
        jobs.set(id, job);
        let audio: HeldAudio | undefined;
        try {
          audio = bytes !== undefined ? audioOf(bytes) : ref !== undefined ? await opts.open(ref) : undefined;
          if (!audio) throw new SvcFailure("gone");
          if (audio.size === 0) throw new SvcFailure("bad", "the recording is empty");
          if (audio.size > maxBytes) throw big();
        } catch (err) {
          jobs.delete(id);
          await audio?.close();
          throw err;
        }
        const sent = audio;
        const langs = typeof input.lang === "string" && input.lang !== "" ? [input.lang] : readLive(config.langs);
        const mime = typeof input.mime === "string" && input.mime !== "" ? input.mime : "application/octet-stream";
        const candidates = transcriber
          ? [{ provider: transcriber.provider.toLowerCase(), model: transcriber.model }]
          : chain.length
            ? chain
            : [{ provider: "soniox", model: readLive(config.model) }];
        const billing = opts.ledger && billingAttempt({ ledger: opts.ledger, payer, service: name, purpose: "transcribe", task: id });
        let trackSoniox = activeTarget === undefined || activeTarget.provider === "soniox";
        let reserved = 0;
        let seconds: number | undefined;
        const { started, result } = startMedia(async (dispatch) => {
          let last: unknown;
          for (const target of candidates) {
            const targetKey = transcriber || !activeTarget ? key : hub?.keyOf(target.provider);
            if (!targetKey) continue;
            const current = driver(target);
            if (!transcriber) trackSoniox = target.provider === "soniox";
            try {
              return await runTranscription({
                target,
                billing: billing && last ? billingAttempt(billing, "fallback") : billing,
                audio: sent.source,
                microsPerSecond: readLive(config.microsPerSecond),
                check(units) {
                  opts.meter.take(asker, units, 0);
                  reserved = units;
                },
                execute(report) {
                  dispatch();
                  return current.transcribe(sent, mime, langs, targetKey, report);
                },
                durationMs: (tokens) => tokens.reduce((max, token) => Math.max(max, token.end), 0),
                onSeconds: (units) => {
                  seconds = units;
                },
              });
            } catch (err) {
              if (reserved) opts.meter.giveBack(asker, reserved, 0);
              reserved = 0;
              seconds = undefined;
              if (!retryMedia(err)) throw err;
              last = err;
            }
          }
          throw last ?? new SvcFailure("busy", "Transcription is unavailable.");
        });
        const task = result
          .then((tokens) => {
            if (trackSoniox) keys.worked();
            const used = seconds ?? secondsOf(tokens, readLive(config.untimedSeconds));
            if (reserved > used) opts.meter.giveBack(asker, reserved - used, 0);
            else opts.meter.add(asker, used - reserved, billing ? 0 : undefined);
            job.tokens = tokens;
          })
          .catch((err: unknown) => {
            job.failed = asFailure(err, trackSoniox ? keys : undefined).message;
          })
          .finally(async () => {
            await sent.close().catch(() => {});
            job.done = true;
            job.at = now();
            work.delete(task);
          });
        work.add(task);
        try {
          await started;
        } catch (err) {
          await task;
          jobs.delete(id);
          throw asFailure(err);
        }
        return { job: id };
      },
    },
    (asker) => (!hasSttKey() ? is(asker, "coordinator") : is(asker, readLive(config.who))),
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
  const ledger = ctx.quota.city.ai;
  if (ledger) ctx.effect(() => ledger.bindPrice("transcription", () => readLive(config.microsPerSecond)), "audio unit price");
  const { keys, store, probe } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: sonioxProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city });
  hub.bindContext(ctx);
  ctx.svc.provide(
    city,
    sttProvider({
      config,
      keys,
      hub,
      ledger,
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
