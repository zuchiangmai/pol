// stt: a recording turned into text, with the time of each piece
// (ARCHITECTURE.md "能力的先后顺序" 5). The recording is a blob the host
// holds, named by its CID (svc.md: "A call carries no file"); a short one may
// come as bytes in the call instead, within the host's request limit. The
// work takes long, so `start` begins it and `get` asks how far it has come,
// as svc.md's example does. The provider is Soniox's asynchronous API, as in
// V0.2, behind `Transcriber`. V0.2's limits: 40 recordings a person a day,
// 200 a city a day, one running for each person, four in all.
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
import { field, fields } from "@pol/boot/config";
import { Cid, RAW, service, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { openBlob } from "../blobs.ts";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import {
  Allowance,
  asFailure,
  asObject,
  bearerProber,
  int,
  isWho,
  KEY_CALL,
  type KeyState,
  type KeyStore,
  keyCalls,
  operatedCity,
  type Prober,
  ProviderError,
  probeMsField,
  providerJson,
  STATE_CALL,
  timedFetch,
  type Who,
  watchKey,
  whoField,
} from "./svc-kit.ts";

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

export const description = service({
  $type: "svc",
  v: 1,
  name: "stt",
  doc: "Turns a recording of speech into text, with the time of each piece.",
  calls: {
    start: {
      doc: "Starts work on one recording: a blob the host holds, or a short one sent along.",
      args: {
        type: "map",
        fields: {
          ref: { type: "link", doc: "The CID of the recording, a blob the host holds." },
          audio: { type: "bytes", doc: "The recording itself, when it is not a blob; within the host's request limit." },
          mime: { type: "string", doc: "The recording's media type, such as audio/webm." },
          lang: { type: "string", doc: "The language spoken, such as zh; default: the city's languages." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this piece of work in get." } } },
      errs: { gone: "The host does not hold the recording." },
    },
    get: {
      doc: "Asks how far a piece of work has come; the text once it is done. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done"],
        fields: {
          done: { type: "boolean" },
          failed: { type: "string", doc: "Why the work failed; then done is true and there is no text." },
          text: { type: "string" },
          tokens: {
            type: "list",
            doc: "The pieces of the text, in order, with their times in milliseconds from the start.",
            items: {
              type: "map",
              req: ["text", "start", "end"],
              fields: {
                text: { type: "string" },
                start: { type: "integer" },
                end: { type: "integer" },
                speaker: { type: "string", doc: "Who speaks, as the provider tells speakers apart: 1, 2, …" },
              },
            },
          },
        },
      },
      errs: { gone: "The host knows no such piece of work." },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});

export interface Token {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

/** Who does the work: one recording to tokens. Throws ProviderError when the provider says no. */
export interface Transcriber {
  readonly provider: string;
  readonly model: string;
  transcribe(audio: Uint8Array, mime: string, langs: readonly string[], key: string): Promise<Token[]>;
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
      const form = new FormData();
      form.append("file", new Blob([audio.slice()], { type: mime }), "recording");
      const file = asObject(
        await providerJson(
          provider,
          await timedFetch(provider, fetcher, url("/v1/files"), { method: "POST", headers: auth(key), body: form }, 180_000),
        ),
      );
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
        for (const t of (transcript?.tokens as unknown[] | undefined) ?? []) {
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
  /** The bytes of a blob the host holds; undefined when it holds none, `big` when it is larger than `max`. */
  read(cid: Cid, max: number): Promise<Uint8Array | undefined>;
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
  const day = new Allowance(86_400_000, now);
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
        let audio: Uint8Array | undefined;
        if (input.ref instanceof Cid) {
          if (input.ref.codec !== RAW) throw new SvcFailure("bad", "ref is the CID of a blob");
          audio = await opts.read(input.ref, config.maxBytes);
          if (!audio) throw new SvcFailure("gone");
        } else if (input.audio instanceof Uint8Array) {
          audio = input.audio;
        } else {
          throw new SvcFailure("bad", "give ref or audio");
        }
        if (audio.length === 0) throw new SvcFailure("bad", "the recording is empty");
        if (audio.length > config.maxBytes) throw new SvcFailure("big", `a recording is at most ${config.maxBytes} bytes`);
        if (runningFor(asker)) throw new SvcFailure("busy", "your last recording is still being transcribed; wait for it");
        if (running() >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        day.take([`p:${asker}`, config.perDay], ["city", config.cityPerDay]);

        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, at: now() };
        jobs.set(id, job);
        const langs = typeof input.lang === "string" && input.lang !== "" ? [input.lang] : config.langs;
        const mime = typeof input.mime === "string" && input.mime !== "" ? input.mime : "application/octet-stream";
        const task = transcriber
          .transcribe(audio, mime, langs, key)
          .then(
            (tokens) => {
              keys.worked();
              job.tokens = tokens;
            },
            (err: unknown) => {
              job.failed = asFailure(err, keys).message;
            },
          )
          .finally(() => {
            job.done = true;
            job.at = now();
            work.delete(task);
          });
        work.add(task);
        return { job: id };
      },
    },
    (asker) => (keys.key === undefined ? is(asker, "coordinator") : is(asker, config.who)),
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
      async read(cid, max) {
        const held = await openBlob(root, cid);
        if (!held) return undefined;
        try {
          if (held.size > max) throw new SvcFailure("big", `a recording is at most ${max} bytes`);
          return new Uint8Array(await held.file.readFile());
        } finally {
          await held.file.close();
        }
      },
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    }),
  );
}
