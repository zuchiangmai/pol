import { createHash, randomBytes } from "node:crypto";
import { ConfigIssue, field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/art";
import type {} from "@pol/host";
import type {} from "@pol/host/quota";
import {
  type AiBudget,
  asFailure,
  asObject,
  balanceOf,
  bearerProber,
  CityServiceHub,
  drawCityImage,
  fetchImage,
  type GeneratedImage,
  IMAGE_ASPECTS,
  type ImageDriver,
  type ImageRequest,
  imageType,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  OPENROUTER_IMAGE_MODEL,
  operatedCity,
  type Prober,
  type Provider,
  ProviderError,
  probeMsField,
  provider,
  resolveArtChain,
  SvcFailure,
  startMedia,
  type Who,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import type { Cid } from "@pol/zu";
import type { Context } from "cordis";

export const name = "art";
export const inject = ["svc", "cities", "records", "quota"];

export const KEY_NAME = "openrouter";

export const ASPECTS = IMAGE_ASPECTS;
const RESOLUTIONS = ["512", "768", "1K", "1.5K", "2K"] as const;

export interface Config {
  readonly base: string;
  readonly model: Volatile<string>;
  readonly keyEnv: string;
  readonly who: Volatile<Who>;
  readonly perDay: Volatile<number>;
  readonly microsPerImage: Volatile<number>;
  readonly cityPerDay: Volatile<number>;
  readonly maxPictures: Volatile<number>;
  readonly running: Volatile<number>;
  readonly maxChars: Volatile<number>;
  readonly maxBytes: Volatile<number>;
  readonly resolution: Volatile<string>;
  readonly timeoutMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
  readonly probeMs: Volatile<number>;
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
  model: field.volatile(field.string(OPENROUTER_IMAGE_MODEL)),
  keyEnv: field.string("OPENROUTER_API_KEY"),
  who: field.volatile(whoField("resident")),
  perDay: field.volatile(field.integer(0, 10_000, 12)),
  microsPerImage: field.volatile(field.integer(0, 1_000_000_000, 0)),
  cityPerDay: field.volatile(field.integer(0, 100_000, 80)),
  maxPictures: field.volatile(field.integer(1, 10, 4)),
  running: field.volatile(field.integer(1, 100, 2)),
  maxChars: field.volatile(field.integer(1, 20_000, 1_000)),
  maxBytes: field.volatile(field.integer(1_024, 50 * 1024 * 1024, 8 * 1024 * 1024)),
  resolution: field.volatile(oneOf(RESOLUTIONS, "1K")),
  timeoutMs: field.volatile(field.integer(1_000, 1_800_000, 120_000)),
  keepMs: field.volatile(field.integer(60_000, 30 * 86_400_000, 86_400_000)),
  probeMs: field.volatile(probeMsField()),
});

export type Picture = GeneratedImage;
export type DrawRequest = ImageRequest;
export type Illustrator = ImageDriver;
export { imageType };

export function openrouter(
  base: string,
  model: Live<string>,
  opts: { resolution: Live<string>; timeoutMs: Live<number>; maxBytes: Live<number>; fetcher?: typeof fetch },
): Illustrator {
  const provider = "OpenRouter";
  const fetcher = opts.fetcher ?? fetch;
  return {
    provider,
    base,
    get resolution() {
      return readLive(opts.resolution);
    },
    get model() {
      return readLive(model);
    },
    async draw(request, key, report) {
      return fetchImage({
        target: { provider: "openrouter", model: readLive(model) },
        base,
        request,
        key,
        report,
        fetcher,
        resolution: readLive(opts.resolution),
        timeoutMs: readLive(opts.timeoutMs),
        maxBytes: readLive(opts.maxBytes),
      });
    },
  };
}

export function openrouterProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("OpenRouter", `${base.replace(/\/$/, "")}/key`, fetcher, (answer) => {
    const data = asObject(asObject(answer)?.data);
    const left = data?.limit_remaining;
    if (typeof left !== "number") return {};
    const balance = balanceOf(left);
    return { ...(left <= 0 ? { empty: true } : {}), ...(balance ? { balance, currency: "USD" } : {}) };
  });
}

export interface Drawn {
  ref: Cid;
  mime: string;
  size: number;
}

interface Job {
  asker: string;
  model: string;
  provider: string;
  done: boolean;
  pictures: Drawn[];
  failed?: string;
  at: number;
}

export interface ArtOptions {
  config: LiveFields<Config>;
  city: string;
  keys: KeyState;
  hub?: CityServiceHub;
  meter: Meter;
  illustrator?: Illustrator;
  ledger?: AiBudget | undefined;
  keep(picture: Picture): Promise<Cid>;
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  store?: KeyStore;
  probe?: () => Promise<void>;
  noted?: (by: string, on: boolean) => void;
}

export function artMeter(config: LiveFields<Config>): MeterSpec {
  return {
    service: name,
    id: "images",
    label: "Image generation",
    unit: "images",
    window: "day",
    perPerson: config.perDay,
    perCity: config.cityPerDay,
    carry: { book: name, name: "day" },
  };
}

export function artProvider(opts: ArtOptions): Provider & { idle(): Promise<void> } {
  const { config, keys, hub, illustrator, is } = opts;
  const now = opts.now ?? Date.now;
  const jobs = new Map<string, Job>();
  const work = new Set<Promise<void>>();
  const routedTarget = () => hub && resolveArtChain(hub.routes(), (p) => (p === "openrouter" || p === "openai") && hub.hasUsableKey(p))[0];
  const model = () => illustrator?.model ?? routedTarget()?.model ?? readLive(config.model);
  const label = () => illustrator?.provider ?? (routedTarget()?.provider === "openai" ? "OpenAI" : "OpenRouter");
  const hasArtKey = (): boolean => keys.key !== undefined || routedTarget() !== undefined;

  const prune = () => {
    const keepMs = readLive(config.keepMs);
    for (const [id, job] of jobs) if (job.done && now() - job.at > keepMs) jobs.delete(id);
  };
  const runningFor = (asker: string) => [...jobs.values()].some((j) => j.asker === asker && !j.done);
  const running = () => [...jobs.values()].filter((j) => !j.done).length;

  const round = async (args: { job: Job; id: string; request: DrawRequest; n: number; key: string; dispatch: () => void }) => {
    const { job, id, request, n, key, dispatch } = args;
    for (let i = 0; i < n; i++) {
      const picture = await drawCityImage({
        hub,
        request,
        driver: illustrator,
        ...(illustrator ? { key } : keys.key ? { key: keys.key } : {}),
        model: readLive(config.model),
        timeoutMs: readLive(config.timeoutMs),
        base: config.base,
        maxBytes: readLive(config.maxBytes),
        resolution: readLive(config.resolution),
        microsPerImage: config.microsPerImage,
        billing: opts.ledger
          ? {
              ledger: opts.ledger,
              payer: opts.ledger.servicePayer(job.asker),
              service: name,
              purpose: "image",
              task: id,
              step: String(i + 1),
            }
          : undefined,
        onDispatch(target) {
          job.model = target.model;
          job.provider = target.provider;
          dispatch();
        },
      });
      if (picture.bytes.length > readLive(config.maxBytes)) throw new ProviderError(label(), 502, "the picture is too large");
      const mime = imageType(picture.bytes);
      if (!mime) throw new ProviderError(label(), 502, "not a PNG, JPEG or WebP picture");
      if (job.provider === "openrouter") keys.worked();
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
        provider: illustrator?.provider ?? "OpenRouter",
        model: () => {
          const target = routedTarget();
          return illustrator?.model ?? (target?.provider === "openrouter" ? target.model : readLive(config.model));
        },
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
          ...(job.done ? { model: job.model, at: job.at } : {}),
        };
      },
      async start(input, ctx) {
        const asker = ctx.asker ?? "";
        opts.ledger?.servicePayer(asker);
        prune();
        const activeTarget = routedTarget();
        const usesPrimaryOpenRouter = activeTarget === undefined || activeTarget.provider === "openrouter";
        const key = activeTarget !== undefined ? (hub?.keyOf(activeTarget.provider) ?? "") : keys.need(label());
        if (key === "") throw new SvcFailure("busy", `no key for ${label()}`);
        if (usesPrimaryOpenRouter) {
          const standing = keys.get().key;
          if (standing === "invalid" || standing === "empty") {
            void opts.probe?.();
            throw new SvcFailure(
              "busy",
              standing === "invalid" ? "this city's OpenRouter key was refused" : "this city's OpenRouter account has no balance",
            );
          }
        }
        const prompt = input.prompt.trim();
        const maxChars = readLive(config.maxChars);
        const maxPictures = readLive(config.maxPictures);
        if (prompt === "") throw new SvcFailure("bad", "say what to draw");
        if (prompt.length > maxChars) throw new SvcFailure("big", `a prompt has at most ${maxChars} characters`);
        const n = input.n === undefined ? 1 : Number(input.n);
        if (!Number.isInteger(n) || n < 1 || n > maxPictures) throw new SvcFailure("bad", `n is from 1 to ${maxPictures}`);
        const aspect = input.aspect === undefined || input.aspect === "" ? "1:1" : input.aspect;
        if (!ASPECTS.some((ratio) => ratio === aspect)) throw new SvcFailure("bad", `aspect is one of ${ASPECTS.join(", ")}`);
        if (runningFor(asker)) throw new SvcFailure("busy", "your last round is still being drawn; wait for it");
        if (running() >= readLive(config.running)) throw new SvcFailure("busy", "this service is busy; try again shortly");
        opts.meter.take(asker, n);

        const id = randomBytes(12).toString("hex");
        const job: Job = { asker, done: false, model: model(), provider: "", pictures: [], at: now() };
        jobs.set(id, job);
        const user = createHash("sha256").update(`${opts.city}${asker}`).digest("hex").slice(0, 16);
        const { started, result } = startMedia((dispatch) => round({ job, id, request: { prompt, aspect, user }, n, key, dispatch }));
        const task = result
          .catch((err: unknown) => {
            opts.meter.giveBack(asker, n - job.pictures.length);
            if (err instanceof ProviderError && err.status === 403) {
              job.failed = `${err.provider} would not draw this prompt with this model (403)`;
              return;
            }
            job.failed = asFailure(err, job.provider === "openrouter" ? keys : undefined).message;
          })
          .finally(() => {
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
    (asker) => (!hasArtKey() ? is(asker, "coordinator") : is(asker, readLive(config.who))),
    keyWards(is),
  );
  return {
    ...calls,
    async idle() {
      await Promise.all([...work]);
    },
  };
}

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
  const meter = ctx.quota.meter(artMeter(config));
  const ledger = ctx.quota.city.ai;
  if (ledger) ctx.effect(() => ledger.bindPrice("image", () => readLive(config.microsPerImage)), "image unit price");
  const drawn = ctx.records.madeBlobs("art");
  ctx.effect(() => {
    const sweep = () => {
      try {
        drawn.sweep(Date.now() - readLive(config.keepMs));
      } catch (err) {
        ctx.logger(name).warn("could not discard old pictures: %s", err instanceof Error ? err.message : String(err));
      }
    };
    sweep();
    const timer = setInterval(sweep, SWEEP_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "art sweep");
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs });
  hub.bindContext(ctx);
  ctx.svc.provide(
    city,
    artProvider({
      config,
      city,
      keys,
      hub,
      ledger,
      keep: async (picture) => drawn.put(picture.bytes, Date.now()),
      meter,
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", KEY_NAME, { by, on }),
    }),
  );
}

export { description };
