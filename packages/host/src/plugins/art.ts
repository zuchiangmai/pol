// art: pictures drawn from a sentence, for the city's apps; the first one to
// ask is 活动's 纪念章 (the events app's keepsake: "写一句想要什么，一轮画
// 四枚，挑一枚"). A round of up to four pictures takes long, so `start`
// begins it and `get` asks how far it has come, as stt does; each picture is
// kept as a blob the host holds, named by its CID (svc.md: "A call carries
// no file"), and the device reads it at /.well-known/rasl/<cid>. A picture
// no record refers to is discarded `keepMs` after it was drawn, as shot's are.
//
// The provider is OpenRouter's image API, behind `Illustrator`:
// POST <base>/images { model, prompt, n: 1, aspect_ratio, resolution, user }
// → { data: [{ b64_json, media_type }] }
// (https://openrouter.ai/docs/api/api-reference/images/generate-an-image,
// https://openrouter.ai/docs/guides/overview/multimodal/image-generation).
// The default model is google/gemini-2.5-flash-image, one the image API
// serves; one picture is asked for at a time, since single-image providers
// refuse n > 1. Only PNG, JPEG and WebP are kept, checked by their first
// bytes (an SVG may carry script). OpenRouter's 403 means the prompt was
// flagged or the model is not open to the account, not a bad key.
//
// The key is the city's `openrouter` key (svc-kit.ts cityKeys), else the
// host's OPENROUTER_API_KEY. It is probed with GET <base>/key, which a
// plain key may ask and which costs nothing
// (https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key):
// its limit_remaining, the key's own credit limit in US dollars, is the
// balance; a key with no limit tells none. The account's balance
// (GET /credits) needs a management key, which a city does not hand over.
//
// Image calls cost more than chat (about US$0.04 a picture), so the
// allowances are small and counted in pictures: 12 a person a day (three
// rounds of four), 80 for the city, one round at a time for each person,
// two in all.
//
//   art/start  { prompt, n?, aspect? } → { job }
//   art/get    { job } → { done, drawn, failed?, pictures: [{ ref, mime, size }], model?, at? }
//   art/state  { check? } → svc-kit.ts STATE_CALL           (coordinators)
//   art/key    { key } → as art/state                       (coordinators: the city's own key)

import { createHash, randomBytes } from "node:crypto";
import { ConfigIssue, field, fields } from "@pol/boot/config";
import { type Cid, service } from "@pol/zu";
import type { Context } from "cordis";
import { madeBlobs } from "../blobs.ts";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import {
  Allowance,
  asFailure,
  asObject,
  balanceOf,
  bearerProber,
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

export const name = "art";
export const inject = ["svc", "cities", "records"];

/** The name the city's OpenRouter key is kept under (svc-kit.ts cityKeys), as the upgrade carries V0.2's. */
export const KEY_NAME = "openrouter";

/** The shapes a picture may take, as OpenRouter's aspect_ratio names them. */
export const ASPECTS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"] as const;
const RESOLUTIONS = ["512", "768", "1K", "1.5K", "2K"] as const;

export interface Config {
  /** OpenRouter's API. */
  readonly base: string;
  readonly model: string;
  /** The environment variable that holds the host's own OpenRouter key. */
  readonly keyEnv: string;
  readonly who: Who;
  /** Pictures a person may have drawn a day, and the whole city. */
  readonly perDay: number;
  readonly cityPerDay: number;
  /** The most pictures one round may ask for. */
  readonly maxPictures: number;
  /** Rounds being drawn at once for the whole city. */
  readonly running: number;
  /** The most characters a prompt may have. */
  readonly maxChars: number;
  /** The largest picture kept, in bytes. */
  readonly maxBytes: number;
  /** The size asked of the provider, as its resolution tiers name it. */
  readonly resolution: string;
  /** How long one picture may take at the provider. */
  readonly timeoutMs: number;
  /** How long a finished round is kept for `get`, and a picture no record refers to. */
  readonly keepMs: number;
  /** How often the host asks OpenRouter about the key on its own; 0: only when a coordinator asks. */
  readonly probeMs: number;
}

function oneOf<T extends string>(list: readonly T[], fallback: T): (value: unknown) => T {
  const read = field.string(fallback);
  return (value) => {
    const v = read(value);
    if (!(list as readonly string[]).includes(v)) throw new ConfigIssue(`must be one of ${list.join(", ")}`);
    return v as T;
  };
}

export const Config = fields<Config>({
  base: field.string("https://openrouter.ai/api/v1"),
  model: field.string("google/gemini-2.5-flash-image"),
  keyEnv: field.string("OPENROUTER_API_KEY"),
  who: whoField("resident"),
  perDay: field.integer(0, 10_000, 12),
  cityPerDay: field.integer(0, 100_000, 80),
  maxPictures: field.integer(1, 10, 4),
  running: field.integer(1, 100, 2),
  maxChars: field.integer(1, 20_000, 1_000),
  maxBytes: field.integer(1_024, 50 * 1024 * 1024, 8 * 1024 * 1024),
  resolution: oneOf(RESOLUTIONS, "1K"),
  timeoutMs: field.integer(1_000, 1_800_000, 120_000),
  keepMs: field.integer(60_000, 30 * 86_400_000, 86_400_000),
  probeMs: probeMsField(),
});

export const description = service({
  $type: "svc",
  v: 1,
  name: "art",
  doc: "Draws pictures from a sentence that says what to draw.",
  calls: {
    start: {
      doc: "Starts drawing a round of pictures from one prompt.",
      args: {
        type: "map",
        req: ["prompt"],
        fields: {
          prompt: { type: "string", doc: "What to draw, in any language." },
          n: { type: "integer", doc: "How many pictures, from 1 to the host's most (4 by default); default 1." },
          aspect: { type: "string", doc: "The picture's shape: 1:1 (default), 4:3, 3:4, 3:2, 2:3, 16:9 or 9:16." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this round in get." } } },
    },
    get: {
      doc: "Asks how far a round has come, with the pictures drawn so far. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done", "drawn", "pictures"],
        fields: {
          done: { type: "boolean" },
          drawn: { type: "integer", doc: "How many pictures are drawn so far." },
          failed: { type: "string", doc: "Why the round stopped; the pictures drawn before it are still given." },
          pictures: {
            type: "list",
            items: {
              type: "map",
              req: ["ref", "mime", "size"],
              fields: {
                ref: { type: "link", doc: "The CID of the picture, a blob the host holds for a day unless a record refers to it." },
                mime: { type: "string", doc: "image/png, image/jpeg or image/webp." },
                size: { type: "integer", doc: "In bytes." },
              },
            },
          },
          model: { type: "string", doc: "The model that drew them." },
          at: { type: "integer", doc: "When the round ended, in milliseconds." },
        },
      },
      errs: { gone: "The host knows no such round." },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
});

export interface Picture {
  bytes: Uint8Array;
  mime: string;
}

export interface DrawRequest {
  prompt: string;
  aspect: string;
  /** Stands for the asker at the provider, without saying who it is. */
  user: string;
}

/** Who does the work: one picture. Throws ProviderError when the provider says no. */
export interface Illustrator {
  readonly provider: string;
  readonly model: string;
  draw(req: DrawRequest, key: string): Promise<Picture>;
}

/** The media type of a picture by its first bytes: PNG, JPEG or WebP; undefined for anything else. */
export function imageType(bytes: Uint8Array): string | undefined {
  const at = (i: number, ...b: number[]) => b.every((x, j) => bytes[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return undefined;
}

/** OpenRouter's image API, one picture a request. */
export function openrouter(
  base: string,
  model: string,
  opts: { resolution: string; timeoutMs: number; maxBytes: number; fetcher?: typeof fetch },
): Illustrator {
  const provider = "OpenRouter";
  const fetcher = opts.fetcher ?? fetch;
  return {
    provider,
    model,
    async draw(req, key) {
      const res = await timedFetch(
        provider,
        fetcher,
        `${base.replace(/\/$/, "")}/images`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            prompt: req.prompt,
            n: 1,
            aspect_ratio: req.aspect,
            resolution: opts.resolution,
            response_format: "b64_json",
            user: req.user,
          }),
        },
        opts.timeoutMs,
      );
      // A base64 answer is a third larger than the picture, and the JSON around it is small.
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > opts.maxBytes * 1.4 + 65_536) {
        await res.body?.cancel().catch(() => undefined);
        throw new ProviderError(provider, 502, "the picture is larger than the host keeps");
      }
      const first = asObject((asObject(await providerJson(provider, res))?.data as unknown[] | undefined)?.[0]);
      const b64 = typeof first?.b64_json === "string" ? first.b64_json : "";
      if (b64 === "") throw new ProviderError(provider, 502, "the answer has no picture");
      if (b64.length > Math.ceil(opts.maxBytes / 3) * 4 + 4)
        throw new ProviderError(provider, 502, "the picture is larger than the host keeps");
      const bytes = new Uint8Array(Buffer.from(b64, "base64"));
      const mime = imageType(bytes);
      if (!mime) throw new ProviderError(provider, 502, "the answer is not a PNG, JPEG or WebP picture");
      return { bytes, mime };
    },
  };
}

/** OpenRouter's key (GET <base>/key): limit_remaining is the key's credit left, in US dollars; 0 or less is empty. */
export function openrouterProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("OpenRouter", `${base.replace(/\/$/, "")}/key`, fetcher, (answer) => {
    const data = asObject(asObject(answer)?.data);
    const left = data?.limit_remaining;
    if (typeof left !== "number") return {};
    const balance = balanceOf(left);
    return { ...(left <= 0 ? { empty: true } : {}), ...(balance ? { balance, currency: "USD" } : {}) };
  });
}

/** A picture as `get` gives it. */
export interface Drawn {
  ref: Cid;
  mime: string;
  size: number;
}

interface Job {
  asker: string;
  done: boolean;
  pictures: Drawn[];
  failed?: string;
  at: number;
}

export interface ArtOptions {
  config: Config;
  city: string;
  keys: KeyState;
  illustrator: Illustrator;
  /** Keeps a picture as a blob the host holds and gives its CID. */
  keep(picture: Picture): Promise<Cid>;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  /** Where the city's own key is kept; without one, the `key` call is refused. */
  store?: KeyStore;
  /** Asks the provider about the key in use (svc-kit.ts KeyProbe). */
  probe?: () => Promise<void>;
  /** Says who changed the city's key, for the city's log. */
  noted?: (by: string, on: boolean) => void;
}

/** The art service as a provider for zu-svc. `idle()` resolves when no round is running, for tests. */
export function artProvider(opts: ArtOptions): Provider & { idle(): Promise<void> } {
  const { config, keys, illustrator, is } = opts;
  const now = opts.now ?? Date.now;
  const day = new Allowance(86_400_000, now);
  const jobs = new Map<string, Job>();
  const work = new Set<Promise<void>>();

  const prune = () => {
    for (const [id, job] of jobs) if (job.done && now() - job.at > config.keepMs) jobs.delete(id);
  };
  const runningFor = (asker: string) => [...jobs.values()].some((j) => j.asker === asker && !j.done);
  const running = () => [...jobs.values()].filter((j) => !j.done).length;

  const round = async (job: Job, req: DrawRequest, n: number, key: string): Promise<void> => {
    for (let i = 0; i < n; i++) {
      const picture = await illustrator.draw(req, key);
      if (picture.bytes.length > config.maxBytes) throw new ProviderError(illustrator.provider, 502, "the picture is too large");
      const mime = imageType(picture.bytes);
      if (!mime) throw new ProviderError(illustrator.provider, 502, "not a PNG, JPEG or WebP picture");
      keys.worked();
      job.pictures.push({ ref: await opts.keep({ bytes: picture.bytes, mime }), mime, size: picture.bytes.length });
    }
  };

  const calls = provider(
    description,
    {
      ...keyCalls({
        service: KEY_NAME,
        keys,
        store: opts.store,
        provider: illustrator.provider,
        model: illustrator.model,
        is,
        ...(opts.probe ? { probe: opts.probe } : {}),
        ...(opts.noted ? { noted: opts.noted } : {}),
      }),
      async get(input, ctx) {
        const asker = ctx.asker ?? "";
        prune();
        const job = jobs.get(input.job);
        if (!job || job.asker !== asker) throw new SvcFailure("gone");
        return {
          done: job.done,
          drawn: job.pictures.length,
          pictures: job.pictures.map((p) => ({ ...p })),
          ...(job.failed !== undefined ? { failed: job.failed } : {}),
          ...(job.done ? { model: illustrator.model, at: job.at } : {}),
        };
      },
      async start(input, ctx) {
        const asker = ctx.asker ?? "";
        prune();
        const key = keys.need(illustrator.provider);
        const standing = keys.get().key;
        if (standing === "invalid" || standing === "empty") {
          // Asked again in the background, so that a key topped up or replaced is seen on the next try.
          void opts.probe?.();
          throw new SvcFailure(
            "busy",
            standing === "invalid" ? "this city's OpenRouter key was refused" : "this city's OpenRouter account has no balance",
          );
        }
        const prompt = input.prompt.trim();
        if (prompt === "") throw new SvcFailure("bad", "say what to draw");
        if (prompt.length > config.maxChars) throw new SvcFailure("big", `a prompt has at most ${config.maxChars} characters`);
        const n = input.n === undefined ? 1 : Number(input.n);
        if (!Number.isInteger(n) || n < 1 || n > config.maxPictures) throw new SvcFailure("bad", `n is from 1 to ${config.maxPictures}`);
        const aspect = input.aspect === undefined || input.aspect === "" ? "1:1" : input.aspect;
        if (!(ASPECTS as readonly string[]).includes(aspect)) throw new SvcFailure("bad", `aspect is one of ${ASPECTS.join(", ")}`);
        if (runningFor(asker)) throw new SvcFailure("busy", "your last round is still being drawn; wait for it");
        if (running() >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        day.takeMany(n, [`p:${asker}`, config.perDay], ["city", config.cityPerDay]);

        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, pictures: [], at: now() };
        jobs.set(id, job);
        const user = createHash("sha256").update(`${opts.city}${asker}`).digest("hex").slice(0, 16);
        const task = round(job, { prompt, aspect, user }, n, key)
          .catch((err: unknown) => {
            // OpenRouter's 403: a flagged prompt or a model the account may not use; the key is not at fault.
            if (err instanceof ProviderError && err.status === 403) {
              job.failed = `${illustrator.provider} would not draw this prompt with this model (403)`;
              return;
            }
            job.failed = asFailure(err, keys).message;
          })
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

/** How often pictures no record refers to are looked for. */
const SWEEP_MS = 3_600_000;

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const storage = ctx.records.storage;
  const root = storage.root;
  const { keys, store, probe } = watchKey(ctx, name, {
    keyName: KEY_NAME,
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: openrouterProber(config.base),
    root,
    city,
  });
  // Each picture is noted in <data>/art/ with when it was drawn (blobs.ts madeBlobs).
  const drawn = madeBlobs(storage, "art");
  ctx.effect(() => {
    const sweep = () => {
      try {
        drawn.sweep(Date.now() - config.keepMs);
      } catch (err) {
        ctx.logger(name).warn("could not discard old pictures: %s", err instanceof Error ? err.message : String(err));
      }
    };
    sweep();
    const timer = setInterval(sweep, SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "art sweep");
  ctx.svc.provide(
    city,
    artProvider({
      config,
      city,
      keys,
      illustrator: openrouter(config.base, config.model, {
        resolution: config.resolution,
        timeoutMs: config.timeoutMs,
        maxBytes: config.maxBytes,
      }),
      keep: async (picture) => drawn.put(picture.bytes, Date.now()),
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", KEY_NAME, { by, on }),
    }),
  );
}
