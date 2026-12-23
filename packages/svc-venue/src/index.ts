import { join } from "node:path";
import { DEFAULT_EDITION_LANGS } from "@pol/app-kit/kinds";
import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import type {} from "@pol/host/blobs";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/records";
import { CityServiceHub, cityKeys, isWho, readKey, SONIOX_ASYNC_MODEL, type Who, whoField } from "@pol/svc-kit";
import { hasRole } from "@pol/zu";
import type { Context } from "cordis";
import {
  createDefaultVenueComposer,
  createSonioxVenueTranscriber,
  DEFAULT_HOLD_BREAK_MS,
  DEFAULT_PHOTO_DEBOUNCE_MS,
  type VenueComposer,
  VenueEngine,
  type VenueEngineOptions,
  type VenueTranscriber,
} from "./pipeline.ts";
import type { VenuePlanner } from "./reconcile.ts";
import { VenueBoard } from "./replay.ts";

export { type ReconcileArchiveEditionsOptions, reconcileArchiveEditions } from "./archive-editions.ts";
export * from "./hant.ts";
export * from "./ogg.ts";
export * from "./pipeline.ts";
export * from "./reconcile.ts";
export * from "./store.ts";
export type { ReplayTranscriptions, TranscriptionDecision, TranscriptionItem } from "./transcriptions.ts";
export type { ReplayTranslations, TranslationItem } from "./translations.ts";

export const name = "venue";
export const inject = ["records", "blobs", "cities", "quota"];

export interface VenueConfig {
  readonly enabled: Volatile<boolean>;
  readonly who: Volatile<Who>;
  readonly langs: Volatile<readonly string[]>;
  readonly sonioxBase: string;
  readonly sonioxKeyEnv: string;
  readonly sonioxModel: Volatile<string>;
  readonly microsPerSecond: Volatile<number | undefined>;
  readonly microsPerMillionTokens: Volatile<number>;
  readonly holdBreakMs: Volatile<number>;
  readonly photoDebounceMs: Volatile<number>;
  readonly waitMs: Volatile<number>;
  readonly pollMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
}

export const Config = fields<VenueConfig>({
  enabled: field.volatile(field.boolean(true)),
  who: field.volatile(whoField("coordinator")),
  langs: field.volatile(field.strings([...DEFAULT_EDITION_LANGS])),
  sonioxBase: field.string("https://api.soniox.com"),
  sonioxKeyEnv: field.string("SONIOX_API_KEY"),
  sonioxModel: field.volatile(field.string(SONIOX_ASYNC_MODEL)),
  microsPerSecond: field.volatile(field.optional(field.integer(0, 1_000_000))),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 0)),
  holdBreakMs: field.volatile(field.integer(100, 4 * 3_600_000, DEFAULT_HOLD_BREAK_MS)),
  photoDebounceMs: field.volatile(field.integer(10, 3_600_000, DEFAULT_PHOTO_DEBOUNCE_MS)),
  waitMs: field.volatile(field.integer(1_000, 86_400_000, 1_800_000)),
  pollMs: field.volatile(field.integer(10, 60_000, 3_000)),
  timeoutMs: field.volatile(field.integer(1_000, 3_600_000, 300_000)),
});

export interface StartVenueDaemonOptions {
  readonly provideBoard?: boolean;
  readonly transcriber?: VenueTranscriber;
  readonly planner?: VenuePlanner;
  readonly composer?: VenueComposer;
  readonly now?: () => number;
}

export function startVenueDaemon(ctx: Context, config: LiveFields<VenueConfig>, overrides: StartVenueDaemonOptions = {}): VenueEngine {
  const storage = ctx.records.storage;
  const root = storage.root;
  const log = ctx.logger("venue");
  const cityDidNow = (): string | undefined => ctx.cities.city();
  const initialCity = cityDidNow();
  const hub = initialCity !== undefined ? new CityServiceHub({ root, city: initialCity, timeoutMs: config.timeoutMs }) : undefined;
  hub?.bindContext(ctx);

  const resolveSonioxKey = (): string | undefined => {
    const city = cityDidNow();
    const ks = city ? cityKeys(root, city) : undefined;
    const ownKey = ks ? (ks.read("stt") ?? ks.read("soniox")) : undefined;
    return hub?.keyOf("soniox") ?? ownKey ?? readKey(config.sonioxKeyEnv);
  };

  const transcriber =
    overrides.transcriber ??
    createSonioxVenueTranscriber({
      base: config.sonioxBase,
      model: config.sonioxModel,
      microsPerSecond: config.microsPerSecond,
      getKey: resolveSonioxKey,
      waitMs: config.waitMs,
      pollMs: config.pollMs,
    });

  const options: VenueEngineOptions = {
    managedReplay: (take) => board.owns(take),
    manageCaption: (...args) => board.translations.offer(...args),
    manageTranscript: (ref) => board.transcriptions.offer(ref),
    storage,
    made: ctx.records.madeBlobs("venue-blobs"),
    readBlob: async (cid) => {
      const held = await ctx.records.openBlob(cid);
      if (!held) return undefined;
      try {
        return new Uint8Array(await held.file.readFile());
      } finally {
        await held.file.close().catch(() => undefined);
      }
    },
    sqlitePath: join(root, "venue.sqlite"),
    getCityDid: cityDidNow,
    getCityView: (city) => {
      const state = ctx.cities.state(city);
      const holding = (role: "coordinator" | "curator" | "inviter") =>
        [...state.roles].filter(([, roles]) => roles.has(role)).map(([did]) => did);
      const closed = ctx.cities.closedAt();
      return {
        did: city,
        label: "",
        me: undefined,
        resident: false,
        roles: [],
        loaded: cityDidNow() === city,
        residents: [...state.residents],
        holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
        terms: ctx.cities.terms(city),
        seatDids: Object.fromEntries(state.seatDids),
        ...(closed === undefined ? {} : { closed }),
      };
    },
    getLedger: () => ctx.quota.city.ai,
    microsPerMillionTokens: config.microsPerMillionTokens,
    isAuthorizedReelSigner: (cityDid, byDid) => {
      if (byDid === cityDid) return true;
      const requiredWho = readLive(config.who);
      if (isWho(ctx, cityDid, byDid, requiredWho)) return true;
      return hasRole(ctx.cities.state(cityDid), byDid, "curator");
    },
    getOfficeDids: (cityDid) => {
      const state = ctx.cities.state(cityDid);
      const out = new Set<string>([cityDid]);
      for (const [did, roles] of state.roles) {
        if (roles.has("coordinator") || roles.has("curator")) out.add(did);
      }
      return out;
    },
    putCityRecord: (type, key, body) => ctx.cities.put(type, key, body),
    enabled: config.enabled,
    who: config.who,
    langs: config.langs,
    holdBreakMs: config.holdBreakMs,
    photoDebounceMs: config.photoDebounceMs,
    transcriber,
    ...(overrides.planner ? { planner: overrides.planner } : {}),
    ...(overrides.composer ? { composer: overrides.composer } : hub ? { composer: createDefaultVenueComposer(hub) } : {}),
    ...(hub ? { hub } : {}),
    canTranslateEditions: () => overrides.composer !== undefined || Boolean(hub && hub.aiChain("fast").length > 0),
    ...(overrides.now ? { now: overrides.now } : {}),
    warn: (msg) => log.warn(msg),
  };
  const engine = new VenueEngine(options);
  const board = new VenueBoard(ctx, engine, options);
  if (overrides.provideBoard) ctx.provide("venueBoard", board);

  const offCheck = ctx.on("records/check", (header) => engine.checkRecord(header));
  const offKept = ctx.on("records/kept", (header) => engine.onRecordKept(header));
  const offBlob = ctx.on("blobs/stored", (cid) => engine.onBlobStored(cid));

  ctx.effect(
    () => () => {
      offCheck();
      offKept();
      offBlob();
      engine.dispose();
    },
    "venue pipeline",
  );

  return engine;
}

export function apply(ctx: Context, config: LiveFields<VenueConfig>): void {
  startVenueDaemon(ctx, config, { provideBoard: true });
}
