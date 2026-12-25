import { cell, derive, keepFields, keepSame, localReady, type Source, sameData } from "@pol/app-kit";
import { manifestOfInWorker, optionalOfInWorker } from "@pol/app-kit/platform";
import { type City, readCityLocal } from "@pol/contract/city";
import {
  type Audience,
  appId,
  INLINE_LISTING_CODE_MAX,
  LISTING_TYPE,
  type Listing,
  listingBody,
  type Manifest,
  marketOf,
  normalizeChunkPath,
  publishedBy,
  RESERVED_NAMES,
  SHORT_NAME,
  WITHDRAWAL_TYPE,
  withdrawalBody,
} from "@pol/contract/market";
import type { ProjectionSource, ProjectionState } from "@pol/contract/projection";
import { type BlobRef, utf8 } from "@pol/zu";
import type { Context } from "cordis";
import { pushCommands } from "./commands.ts";
import { type Change, type Code, type NewApp, type Push, type PushApp, type PushModel, SUMMARY_MAX } from "./model.ts";
import { type PushAppView, pushAppsUnit, pushWatchUnit } from "./unit.ts";

export class PushError extends Error {
  override name = "PushError";
}

interface PushConfig {
  readonly city: string;
  readonly label: string;
}

interface Release {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly notes: string;
  readonly code: string;
  readonly chunks?: Readonly<Record<string, string>>;
  readonly existingBundle?: BlobRef;
  readonly existingChunks?: Readonly<Record<string, BlobRef>>;
  readonly existingTypes?: Listing["types"];
  readonly optional?: readonly string[];
  readonly replacingCode: boolean;
  readonly manifest: Manifest;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  readonly for?: readonly Audience[];
  readonly desk?: boolean;
}

function normalizeChunks(raw: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> | undefined {
  if (!raw) return undefined;
  const entries = Object.entries(raw);
  if (entries.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [key, src] of entries) {
    const norm = normalizeChunkPath(key);
    if (!norm || norm in out) throw new PushError(`invalid chunk path: ${key}`);
    out[norm] = src;
  }
  return Object.fromEntries(
    Object.keys(out)
      .sort()
      .map((k) => [k, out[k] as string]),
  );
}

interface PushInside {
  readonly model: PushModel;
  app(id: string): PushApp | undefined;
}

interface TownSide {
  readonly town: City | undefined;
  readonly ready: boolean;
  readonly error: string | undefined;
}

const length = (text: string): number => [...text].length;
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function kept(was: Push, next: Push): Push {
  const apps = next.apps.map((a) => {
    const prev = was.apps.find((p) => p.id === a.id);
    return prev ? keepFields(prev, a) : a;
  });
  return keepFields(was, { ...next, apps });
}

function sameCityState(a: City | undefined, b: City | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.did === b.did && sameData(a.state.residents, b.state.residents) && sameData(a.state.roles, b.state.roles);
}

export function pushOf(ctx: Context, config: PushConfig): PushInside {
  const city = config.city;
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "push.model",
  );

  const me = (): string | undefined => ctx.get("keys")?.did();
  const townOf = async (): Promise<City> => {
    const kept = await ctx.get("city")?.town?.();
    if (kept?.did === city) return kept;
    if (typeof ctx.store.want === "function") {
      void ctx.store.want({ to: city, type: "city/role" }).catch(() => undefined);
      void ctx.store.want({ to: city, type: "city/invite" }).catch(() => undefined);
    }
    return readCityLocal(ctx.store, city);
  };
  const readServices = (): readonly string[] =>
    ((ctx.services ?? ctx.get("services"))?.list() ?? []).filter((x) => x.active !== undefined).map((x) => x.name);

  const unit = pushAppsUnit(city);
  const appsFoldCell = cell<PushAppView>(unit.view(unit.init()));
  const appsStatusCell = cell<ProjectionState>({ ready: city === "" });
  const townCell = cell<TownSide>({ town: undefined, ready: city === "", error: undefined });
  const meCell = cell<string | undefined>(me());
  const servicesCell = cell<readonly string[]>(readServices());
  const openedCell = cell<boolean>(false);

  const refreshServices = (): void => {
    if (!live) return;
    servicesCell.set(keepSame(servicesCell.getSnapshot(), readServices()));
  };

  let appsUnit: ProjectionSource<PushAppView> | undefined;
  let appsStops: (() => void)[] = [];
  let watchUnit: ProjectionSource<number> | undefined;
  let unsubWatch: (() => void) | undefined;
  let townRunning: Promise<void> | undefined;
  let townAgain = false;

  ctx.effect(
    () => () => {
      for (const stop of appsStops) stop();
      appsStops = [];
      unsubWatch?.();
      unsubWatch = undefined;
      watchUnit?.dispose();
      watchUnit = undefined;
      appsUnit?.dispose();
      appsUnit = undefined;
    },
    "push.watch",
  );

  const syncAppsFallback = async (): Promise<void> => {
    if (!city) {
      appsStatusCell.set({ ready: true });
      return;
    }
    if (appsUnit) {
      await localReady(appsUnit);
      appsFoldCell.set(appsUnit.getSnapshot());
      appsStatusCell.set(appsUnit.status.getSnapshot());
      return;
    }
    let state = unit.init();
    const readRecs = (q: (typeof unit.reads)[number]) => {
      if (typeof ctx.store.want === "function") void ctx.store.want(q).catch(() => undefined);
      return typeof ctx.store.localQuery === "function" ? ctx.store.localQuery(q) : ctx.store.query(q);
    };
    const slices = await Promise.all(unit.reads.map((q) => readRecs(q)));
    for (const recs of slices) {
      for (const r of recs) state = unit.apply(state, r);
    }
    appsFoldCell.set(unit.view(state));
    appsStatusCell.set({ ready: true });
  };

  const syncTownOnce = async (): Promise<void> => {
    if (!city) {
      townCell.set({ town: undefined, ready: true, error: undefined });
      return;
    }
    try {
      const nextTown = await townOf();
      if (!live) return;
      const prev = townCell.getSnapshot();
      if (prev.ready && prev.error === undefined && sameCityState(prev.town, nextTown)) return;
      townCell.set({ town: nextTown, ready: true, error: undefined });
    } catch (err) {
      if (!live) return;
      townCell.set({ town: townCell.getSnapshot().town, ready: true, error: message(err) });
    }
  };

  const reloadTown = (): Promise<void> => {
    if (townRunning) {
      townAgain = true;
      return townRunning;
    }
    townRunning = (async () => {
      try {
        do {
          townAgain = false;
          await syncTownOnce();
          if (!appsUnit && city) await syncAppsFallback();
        } while (townAgain);
      } finally {
        townRunning = undefined;
      }
    })();
    return townRunning;
  };

  const open = (): void => {
    if (openedCell.getSnapshot()) return;
    openedCell.set(true);
    meCell.set(me());
    refreshServices();
    const projections = ctx.projections ?? ctx.get("projections");
    if (city && projections) {
      const registered = projections.register(pushAppsUnit(city));
      appsUnit = registered;
      const syncFromProj = (): void => {
        if (!live) return;
        appsFoldCell.set(registered.getSnapshot());
        appsStatusCell.set(registered.status.getSnapshot());
      };
      appsStops = [registered.subscribe(syncFromProj), registered.status.subscribe(syncFromProj)];
      syncFromProj();

      let watchReady = false;
      watchUnit = projections.register(pushWatchUnit(city));
      unsubWatch = watchUnit.subscribe(() => {
        if (!watchReady) {
          watchReady = true;
          return;
        }
        void reloadTown().catch((err: unknown) => ctx.logger("push").warn(err));
      });
    }
    void reloadTown().catch((err: unknown) => ctx.logger("push").warn(err));
    const svc = ctx.services ?? ctx.get("services");
    if (svc) {
      void svc.settled().then(() => {
        refreshServices();
      });
    }
  };

  let last: Push = {
    city,
    label: config.label,
    loaded: false,
    resident: false,
    myName: "",
    apps: [],
    services: [],
    error: undefined,
  };

  const derived = derive(
    [openedCell, appsFoldCell, appsStatusCell, townCell, meCell, servicesCell],
    (opened, folded, status, townSnap, did, services): Push => {
      if (!opened) return last;
      if (!city) {
        last = kept(last, {
          city: "",
          label: config.label,
          loaded: true,
          resident: false,
          myName: "",
          apps: [],
          services,
          error: undefined,
        });
        return last;
      }
      if (!status.ready || !townSnap.ready) {
        last = kept(last, { ...last, services });
        return last;
      }
      const err = townSnap.error ?? status.error;
      if (err !== undefined || !townSnap.town) {
        last = kept(last, { ...last, loaded: true, services, error: err });
        return last;
      }
      const resident = did !== undefined && townSnap.town.state.residents.has(did);
      const pending = new Set([...folded.current, ...folded.history].filter((r) => r.pending === true).map((r) => r.cid.toString()));
      const withdrawing = new Set(
        folded.current
          .filter((r) => r.pending === true && r.header.type === WITHDRAWAL_TYPE && r.header.by === did)
          .map((r) => r.header.key),
      );
      const published = did ? publishedBy(did, folded.history, marketOf(city, folded.current, townSnap.town.state)) : [];
      const apps = published.map(
        (a): PushApp => ({
          ...a,
          pending: pending.has(a.latest.cid) || withdrawing.has(a.name),
        }),
      );
      const myName = did ? (folded.cards.get(did) ?? "") : "";
      last = kept(last, {
        city,
        label: config.label,
        loaded: true,
        resident,
        myName,
        apps,
        services,
        error: undefined,
      });
      return last;
    },
  );

  const source: Source<Push> = {
    getSnapshot: () => derived.getSnapshot(),
    subscribe(listener) {
      open();
      return derived.subscribe(listener);
    },
  };

  async function fresh(): Promise<void> {
    open();
    meCell.set(me());
    refreshServices();
    await townRunning;
    await Promise.all([syncAppsFallback(), reloadTown()]);
    derived.getSnapshot();
  }

  ctx.on("keys/loaded", () => {
    meCell.set(me());
    if (openedCell.getSnapshot()) {
      void reloadTown().catch((err: unknown) => ctx.logger("push").warn(err));
    }
  });
  ctx.on("internal/service", refreshServices);

  const app = (id: string): PushApp | undefined => derived.getSnapshot().apps.find((a) => a.id === id);

  async function write(release: Release, first: boolean): Promise<void> {
    await fresh();
    const snap = derived.getSnapshot();
    const did = me();
    if (did !== undefined && !snap.resident) throw new PushError(`only residents of ${city} publish to its workshop`);
    if (!SHORT_NAME.test(release.name)) throw new PushError(`not a short name: ${release.name}`);
    if (first && RESERVED_NAMES.has(release.name)) throw new PushError(`${release.name} is an address of the page's own`);
    if (!release.title.trim()) throw new PushError("an app has a name");
    if (!release.version.trim()) throw new PushError("a version has a number");
    if (length(release.summary.trim()) > SUMMARY_MAX) throw new PushError(`a summary is at most ${SUMMARY_MAX} characters`);
    const existing = did === undefined ? undefined : app(appId(did, release.name));
    if (first && existing) throw new PushError(`${release.name} is published already; publish a new version of it`);
    if (!first && did !== undefined) {
      if (!existing) throw new PushError(`${release.name} is not published`);
      if (existing.status === "takenDown") throw new PushError(`${city} took ${release.name} down`);
      if (existing.status === "withdrawn") throw new PushError(`${release.name} is withdrawn`);
      const details = release.version.trim() === existing.latest.version && !release.replacingCode;
      if (!details && existing.versions.some((x) => x.version === release.version.trim())) {
        throw new PushError(`${release.version} is published already`);
      }
    }
    const files = ctx.get("files", false) as { put(bytes: Uint8Array, type: string): Promise<{ readonly ref: BlobRef }> } | undefined;
    const chunkEntries = release.chunks ? Object.entries(release.chunks) : [];
    const entryBytes = utf8(release.code);
    const hasChunks = chunkEntries.length > 0;
    if (release.replacingCode && hasChunks && !files) {
      throw new PushError("file storage is required for multi-chunk apps");
    }
    const useBlobs = Boolean(release.replacingCode && files && (hasChunks || entryBytes.byteLength > INLINE_LISTING_CODE_MAX));
    let code = release.code;
    let bundle: BlobRef | undefined = release.replacingCode ? undefined : release.existingBundle;
    let chunks: Record<string, BlobRef> | undefined = release.replacingCode
      ? undefined
      : release.existingChunks
        ? { ...release.existingChunks }
        : undefined;
    if (useBlobs && files) {
      const keptEntry = await files.put(entryBytes, "text/javascript");
      bundle = keptEntry.ref;
      code = "";
      if (hasChunks) {
        const storedChunks: Record<string, BlobRef> = {};
        for (const [path, src] of chunkEntries) {
          storedChunks[path] = (await files.put(utf8(src), "text/javascript")).ref;
        }
        chunks = storedChunks;
      }
    }
    const types = release.replacingCode ? release.manifest.types : release.existingTypes;
    const body = listingBody({
      name: release.name,
      title: release.title.trim(),
      summary: release.summary.trim(),
      version: release.version.trim(),
      notes: release.notes.trim(),
      code,
      ...(bundle ? { bundle } : {}),
      ...(chunks && Object.keys(chunks).length > 0 ? { chunks } : {}),
      ...(types && types.length > 0 ? { types } : {}),
      ...(release.optional !== undefined ? { optional: release.optional } : {}),
      grants: release.manifest.grants,
      services: release.manifest.services,
      category: release.category,
      icon: release.icon,
      color: release.color,
      ...(release.for ? { for: release.for } : {}),
      ...(release.desk === false ? { desk: false } : {}),
    });
    await ctx.store.write({ type: LISTING_TYPE, key: release.name, to: city, body });
    await fresh();
  }

  const manifestIn = async (code: string, chunks?: Readonly<Record<string, string>>): Promise<Manifest> => {
    try {
      return await manifestOfInWorker(code, chunks ? { chunks } : {});
    } catch {
      throw new PushError("this is not a pol app's code");
    }
  };

  const inspectAction = async (file: {
    readonly name: string;
    readonly size: number;
    readonly text: string;
    readonly chunks?: Readonly<Record<string, string>>;
  }): Promise<Code> => {
    const base = { file: file.name, size: file.size, text: file.text };
    try {
      const chunks = normalizeChunks(file.chunks);
      const manifest = await manifestOfInWorker(file.text, chunks ? { chunks } : {});
      return { ...base, ...(chunks ? { chunks } : {}), manifest } satisfies Code;
    } catch {
      return { ...base, manifest: undefined } satisfies Code;
    }
  };
  const publishAction = async (next: NewApp): Promise<string> => {
    const chunks = normalizeChunks(next.chunks);
    const [manifest, optional] = await Promise.all([
      manifestIn(next.code, chunks),
      optionalOfInWorker(next.code, chunks ? { chunks } : {}),
    ]);
    await write(
      {
        ...next,
        ...(chunks ? { chunks } : {}),
        notes: "",
        manifest,
        optional,
        replacingCode: true,
      },
      true,
    );
    return appId(me() ?? "", next.name);
  };
  const releaseAction = async (id: string, change: Change): Promise<void> => {
    await fresh();
    const target = app(id);
    if (!target) throw new PushError(`no app ${id} of yours is in ${city}`);
    const l = target.latest;
    const replacingCode = change.code !== undefined || change.chunks !== undefined;
    const chunks = replacingCode ? normalizeChunks(change.chunks) : undefined;
    let code = replacingCode ? (change.code ?? l.code) : l.code;
    if (replacingCode && change.code === undefined && code === "" && l.bundleCid) {
      const reader = ctx.get("files", false) as { read(cid: string): Promise<Uint8Array | undefined> } | undefined;
      const bytes = await reader?.read(l.bundleCid);
      if (bytes) code = new TextDecoder().decode(bytes);
    }
    const manifest = replacingCode
      ? await manifestIn(code, chunks)
      : { services: l.services, grants: l.grants, types: l.types ? [...l.types] : [] };
    const optional = replacingCode ? await optionalOfInWorker(code, chunks ? { chunks } : {}) : l.optional;
    const details = !replacingCode && change.version.trim() === l.version;
    const notes = details ? l.notes : change.notes;
    const { title, summary, category, color, icon, version } = change;
    await write(
      {
        name: l.name,
        title,
        summary,
        category,
        color,
        icon,
        version,
        notes,
        code,
        ...(chunks ? { chunks } : {}),
        ...(l.bundle ? { existingBundle: l.bundle } : {}),
        ...(l.chunks ? { existingChunks: l.chunks } : {}),
        ...(l.types ? { existingTypes: l.types } : {}),
        ...(optional !== undefined ? { optional } : {}),
        replacingCode,
        manifest,
        for: l.for,
        desk: l.desk,
      },
      false,
    );
  };
  const withdrawAction = async (id: string, ok: boolean): Promise<void> => {
    await fresh();
    const target = app(id);
    if (!target) throw new PushError(`no app ${id} of yours is in ${city}`);
    if (target.status === "takenDown") throw new PushError(`${city} took ${target.name} down`);
    if ((target.status === "withdrawn") === ok) return;
    const body = withdrawalBody(target.latest.publisher, target.name, ok);
    await ctx.store.write({ type: WITHDRAWAL_TYPE, key: target.name, to: city, body });
    await fresh();
  };

  const ops = { inspect: inspectAction, publish: publishAction, release: releaseAction, withdraw: withdrawAction };
  const model: PushModel = {
    sources: { push: source },
    commands: pushCommands({ snapshot: () => derived.getSnapshot(), ready: fresh, ...ops }),
  };
  return { model, app };
}
