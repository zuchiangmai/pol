// stt: a recording turned into text, with the time of each piece
// (ARCHITECTURE.md "Kernel and default plugins" 5). The recording is a blob the host
// holds, named by its CID (svc.md: "A call carries no file"); a short one may
// come as bytes in the call instead, within the host's request limit. The
// work takes long, so `start` begins it and `get` asks how far it has come,
// as svc.md's example does. The provider is Soniox's asynchronous API, as in
// V0.2, behind `Transcriber`. V0.2's limits: 40 recordings a person a day,
// 200 a city a day, one running for each person, four in all. `start` says no
// (busy, used up, too large) before it opens the recording, and the recording
// goes to the provider as a stream from the host's file: it is never read
// into memory whole.
//
// Soniox documents no balance in its API, so the key is probed with the list
// of its models, which costs nothing and needs the key: GET <base>/v1/models
// (https://docs.soniox.com/stt/api-reference/models/get_models). A 402 from a
// real call still marks the key empty.
//
//   stt/start  { ref? | audio?, mime?, lang? } → { job }
//   stt/get    { job } → { done, failed?, text?, tokens? }
//   stt/state  { check? } → svc-kit.ts STATE_CALL           (coordinators)
//   stt/key    { key } → as stt/state                      (coordinators: the city's own key, svc-kit.ts)

import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/stt";
import type {} from "@pol/host";
import {
  Allowance,
  asArray,
  asFailure,
  asObject,
  bearerProber,
  int,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  operatedCity,
  type Prober,
  type Provider,
  ProviderError,
  probeMsField,
  provider,
  providerJson,
  SvcFailure,
  timedFetch,
  type UsageBook,
  usageBook,
  type Who,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import type { Context } from "cordis";

export const name = "stt";
export const inject = ["svc", "cities", "records"];

export interface Config {
  readonly base: string;
  readonly model: string;
  readonly keyEnv: string;
  readonly who: Who;
  /** The languages the provider listens for when a call names none. */
  readonly langs: readonly string[];
  readonly perDay: number;
  readonly cityPerDay: number;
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
  perDay: field.integer(0, 100_000, 40),
  cityPerDay: field.integer(0, 1_000_000, 200),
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

/** A media type as a multipart header may carry it; anything else is sent as bytes. */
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
        // Nothing of the recording stays at the provider; best effort, as in V0.2.
        const gone = (path: string) =>
          timedFetch(provider, fetcher, url(path), { method: "DELETE", headers: auth(key) }, 10_000).catch(() => {});
        if (jobId) await gone(`/v1/transcriptions/${jobId}`);
        await gone(`/v1/files/${fileId}`);
      }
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
  transcriber: Transcriber;
  /** A blob the host holds, opened and not read yet; undefined when it holds none. */
  open(cid: Cid): Promise<HeldAudio | undefined>;
  /** Where the uses are counted on disk, so a quota holds across a restart (svc-kit usage.ts); in memory only without one. */
  usage?: UsageBook;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  /** Where the city's own key is kept; without one, the `key` call is refused. */
  store?: KeyStore;
  /** Asks the provider about the key in use (svc-kit.ts KeyProbe). */
  probe?: () => Promise<void>;
  /** Says who changed the city's key, for the city's log. */
  noted?: (by: string, on: boolean) => void;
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
  const { config, keys, transcriber, is } = opts;
  const now = opts.now ?? Date.now;
  const day = new Allowance(86_400_000, now, opts.usage && { book: opts.usage, name: "day" });
  const jobs = new Map<string, Job>();
  const work = new Set<Promise<void>>();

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
        const key = keys.need(transcriber.provider);
        const ref = input.ref instanceof Cid ? input.ref : undefined;
        const bytes = ref === undefined && input.audio instanceof Uint8Array ? input.audio : undefined;
        if (ref === undefined && bytes === undefined) throw new SvcFailure("bad", "give ref or audio");
        if (ref !== undefined && ref.codec !== RAW) throw new SvcFailure("bad", "ref is the CID of a blob");
        const big = (): SvcFailure => new SvcFailure("big", `a recording is at most ${config.maxBytes} bytes`);
        if (bytes !== undefined && bytes.length === 0) throw new SvcFailure("bad", "the recording is empty");
        if (bytes !== undefined && bytes.length > config.maxBytes) throw big();
        // Said before the recording is opened: a person who may not start one now is turned down at no cost to the host.
        if (runningFor(asker)) throw new SvcFailure("busy", "your last recording is still being transcribed; wait for it");
        if (running() >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        const takers = [[`p:${asker}`, config.perDay] as const, ["city", config.cityPerDay] as const];
        day.check(1, ...takers);

        // The job holds its place while the blob is opened, so a second start by the same person is busy.
        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, at: now() };
        jobs.set(id, job);
        let audio: HeldAudio | undefined;
        try {
          audio = bytes !== undefined ? audioOf(bytes) : ref !== undefined ? await opts.open(ref) : undefined;
          if (!audio) throw new SvcFailure("gone");
          if (audio.size === 0) throw new SvcFailure("bad", "the recording is empty");
          if (audio.size > config.maxBytes) throw big();
          day.take(...takers);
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
              keys.worked();
              job.tokens = tokens;
            },
            (err: unknown) => {
              job.failed = asFailure(err, keys).message;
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
    (asker) => (keys.key === undefined ? is(asker, "coordinator") : is(asker, config.who)),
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
  const usage = usageBook(root, city, name);
  ctx.effect(() => () => usage.close(), "stt usage");
  const { keys, store, probe } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: sonioxProber(config.base),
    root,
    city,
  });
  ctx.svc.provide(
    city,
    sttProvider({
      config,
      keys,
      transcriber: soniox(config.base, config.model, { waitMs: config.waitMs, pollMs: config.pollMs }),
      async open(cid) {
        const held = await ctx.records.openBlob(cid);
        return held && fileAudio(held);
      },
      usage,
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    }),
  );
}

export { description };
