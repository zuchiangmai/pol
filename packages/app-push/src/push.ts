// 出品's model: the person's apps in the city and what they do with them,
// read from the records on this device into one source (model.ts Push). The
// apps that came with pol are not here: they are the city-state's (城邦's)
// by default, and the workshop lists them as pol's without anyone publishing
// them (owner 2026-11-20).
//
// It reads once something listens to its source (the page is open) or an
// action is called, and from then on again whenever a record of the city
// changes here (store/batch) or another person is on the device
// (keys/loaded): a device whose person never opens 出品 reads nothing for it.
// Every reading reads this device alone: the city's records through the
// store and its projections, never the city's host; bringing the device in
// line with the host is the sync service's work. A part that did not change
// keeps its reference, so a component that picks it is not drawn again.
//
// Each action decides here, whatever the page shows: only a resident
// publishes (0124), a reserved name is refused for a first version (0151), a
// version is published once, and an app the city took down takes no new
// version. Someone with no identity is not stopped here: the action writes,
// and the store, which asks them for one first (store/no-identity), refuses. A record is kept on this device first and sent when the city can
// be reached, so publishing works offline; until the host keeps it the app
// says it is pending.

import { type Cell, cell, type Source } from "@pol/app-kit/source";
import { type City, readCity } from "@pol/contract/city";
import {
  type Audience,
  appId,
  LISTING_TYPE,
  listingBody,
  type Manifest,
  manifestOf,
  marketOf,
  publishedBy,
  RESERVED_NAMES,
  SHORT_NAME,
  WITHDRAWAL_TYPE,
  withdrawalBody,
} from "@pol/contract/market";
import { allUnit, type ProjectionSource } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import type { Context } from "cordis";
import { type Change, type Code, type NewApp, type Push, type PushApp, type PushModel, SUMMARY_MAX } from "./model.ts";

export class PushError extends Error {
  override name = "PushError";
}

export interface PushConfig {
  readonly city: string;
  readonly label: string;
}

/** What a publish writes: one version of one app. */
interface Release {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly notes: string;
  readonly code: string;
  readonly manifest: Manifest;
  readonly category: string;
  readonly icon: string;
  readonly color: string;
  /** Whom it is for; a new version of a listing keeps what the last one said. Absent: everyone. */
  readonly for?: readonly Audience[];
  /** False for an app with no tile; absent: a tile. */
  readonly desk?: boolean;
}

/** What the model keeps beside its source: the city as last read, for the actions and the dialog. */
export interface PushInside {
  readonly model: PushModel;
  /** The person's app under its ID, as last read. */
  app(id: string): PushApp | undefined;
}

const length = (text: string): number => [...text].length;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function kept(was: Push, next: Push): Push {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const push: Push = {
    ...next,
    apps: keep(was.apps, next.apps),
    services: keep(was.services, next.services),
  };
  return (Object.keys(push) as (keyof Push)[]).every((k) => push[k] === was[k]) ? was : push;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function pushOf(ctx: Context, config: PushConfig): PushInside {
  const city = config.city;
  const push: Cell<Push> = cell<Push>({
    city,
    label: config.label,
    loaded: false,
    resident: false,
    myName: "",
    apps: [],
    services: [],
    error: undefined,
  });
  let town: City | undefined;
  let again = false;
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "push.model",
  );

  const me = (): string | undefined => ctx.get("keys")?.did();
  const isResident = (): boolean => {
    const did = me();
    return did !== undefined && (town?.state.residents.has(did) ?? false);
  };
  const app = (id: string): PushApp | undefined => push.getSnapshot().apps.find((a) => a.id === id);

  // The city's app/* records as they stand, and the history of its listings, for the versions.
  let currentUnit: ProjectionSource<readonly HeldRecord[]> | undefined;
  let historyUnit: ProjectionSource<readonly HeldRecord[]> | undefined;
  const ensureUnits = (): readonly [ProjectionSource<readonly HeldRecord[]>, ProjectionSource<readonly HeldRecord[]>] => {
    if (!currentUnit) currentUnit = ctx.projections.register(allUnit("push.current", [{ to: city, type: "app/*" }]));
    if (!historyUnit) historyUnit = ctx.projections.register(allUnit("push.history", [{ to: city, type: LISTING_TYPE, all: true }]));
    return [currentUnit, historyUnit];
  };

  /**
   * The name on a person's own card in the city (site/card, key "card", as 花园 writes it); empty while they
   * have none. The card a city keeps from someone's V0.2 identity is not read here.
   */
  async function nameOn(did: string): Promise<string> {
    const cards = await ctx.store.query({ to: city, by: did, type: "site/card", key: "card" });
    const name = cards.find((c) => c.header.by === did)?.body?.name;
    return typeof name === "string" ? name.trim() : "";
  }

  async function read(): Promise<Push> {
    const was = push.getSnapshot();
    const services = ctx.services
      .list()
      .filter((x) => x.active !== undefined)
      .map((x) => x.name);
    if (!city) return { ...was, loaded: true, services };
    try {
      const [currentSrc, historySrc] = ensureUnits();
      const [current, history, read] = await Promise.all([currentSrc.settled(), historySrc.settled(), readCity(ctx.store, city)]);
      town = read;
      const did = me();
      const pending = new Set([...current, ...history].filter((r) => r.pending === true).map((r) => r.cid.toString()));
      // A withdrawal waits to be sent under the app's short name, signed by its publisher.
      const withdrawing = new Set(
        current.filter((r) => r.pending === true && r.header.type === WITHDRAWAL_TYPE && r.header.by === did).map((r) => r.header.key),
      );
      const published = did ? publishedBy(did, history, marketOf(city, current, read.state)) : [];
      const apps = published.map((a): PushApp => ({ ...a, pending: pending.has(a.latest.cid) || withdrawing.has(a.name) }));
      return {
        city,
        label: config.label,
        loaded: true,
        resident: isResident(),
        myName: did ? await nameOn(did) : "",
        apps,
        services,
        error: undefined,
      };
    } catch (err) {
      return { ...was, loaded: true, services, error: message(err) };
    }
  }

  // Records change behind the page, or another person is on this device: read again, once 出品 is open. Opened, it
  // reads at once, and once more when the city services have settled.
  let opened = false;
  let watchUnit: ProjectionSource<readonly HeldRecord[]> | undefined;
  let unsubWatch: (() => void) | undefined;
  ctx.effect(
    () => () => {
      unsubWatch?.();
      unsubWatch = undefined;
      watchUnit?.dispose();
      watchUnit = undefined;
      currentUnit?.dispose();
      currentUnit = undefined;
      historyUnit?.dispose();
      historyUnit = undefined;
    },
    "push.watch",
  );
  const open = (): void => {
    if (opened) return;
    opened = true;
    if (city) {
      let ready = false;
      watchUnit = ctx.projections.register(allUnit("push.city", [{ to: city, all: true }], { localOnly: true }));
      unsubWatch = watchUnit.subscribe(() => {
        if (!ready) {
          ready = true;
          return;
        }
        reload();
      });
    }
    reload();
    void ctx.services.settled().then(() => {
      if (live) reload();
    });
  };
  /** The reading under way, which reads once more when a change came meanwhile. */
  let running: Promise<void> | undefined;
  function load(): Promise<void> {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          const next = await read();
          if (live) push.set(kept(push.getSnapshot(), next));
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }
  /** Reads now and waits for it: after the reading under way, one more that starts after this call. */
  async function fresh(): Promise<void> {
    open();
    await running;
    await load();
  }
  const reload = (): void => void load().catch((err: unknown) => ctx.logger("push").warn(err));

  ctx.on("keys/loaded", () => {
    if (opened) reload();
  });
  /** The source as the page gets it: listening to it opens 出品. */
  const source: Source<Push> = {
    getSnapshot: push.getSnapshot,
    subscribe(listener) {
      open();
      return push.subscribe(listener);
    },
  };

  /**
   * Publishes the first version of an app, or a new version of one this person published. A listing always carries
   * code (market.ts): written again with the current version's code and number, it changes only the app's details
   * (name, summary, category, icon), and devices that have the app show them (apps.follow).
   */
  async function write(release: Release, first: boolean): Promise<void> {
    await fresh();
    // With no identity, nothing here is the person's yet: the store refuses the write itself.
    const did = me();
    if (did !== undefined && !isResident()) throw new PushError(`only residents of ${city} publish to its workshop`);
    if (!SHORT_NAME.test(release.name)) throw new PushError(`not a short name: ${release.name}`);
    // An app published under a reserved name before the list had it keeps its versions coming, at /app/<ID>.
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
      const details = release.version.trim() === existing.latest.version && release.code === existing.latest.code;
      if (!details && existing.versions.some((x) => x.version === release.version.trim()))
        throw new PushError(`${release.version} is published already`);
    }
    const body = listingBody({
      name: release.name,
      title: release.title.trim(),
      summary: release.summary.trim(),
      version: release.version.trim(),
      notes: release.notes.trim(),
      code: release.code,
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

  const manifestIn = (code: string): Manifest => {
    try {
      return manifestOf(code);
    } catch {
      throw new PushError("this is not a pol app's code");
    }
  };

  const model: PushModel = {
    sources: { push: source },
    async inspect(file) {
      const base = { file: file.name, size: file.size, text: file.text };
      try {
        return { ...base, manifest: manifestOf(file.text) } satisfies Code;
      } catch {
        return { ...base, manifest: undefined } satisfies Code;
      }
    },
    async publish(next: NewApp) {
      await write({ ...next, notes: "", manifest: manifestIn(next.code) }, true);
      // Written, so signed: the person who signed it is on the device.
      return appId(me() ?? "", next.name);
    },
    async release(id: string, change: Change) {
      await fresh();
      const target = app(id);
      if (!target) throw new PushError(`no app ${id} of yours is in ${city}`);
      const l = target.latest;
      const code = change.code ?? l.code;
      const manifest = change.code === undefined ? { services: l.services, grants: l.grants, types: [] } : manifestIn(change.code);
      const details = code === l.code && change.version.trim() === l.version;
      // The details alone keep what the version said of itself; a new version keeps whom the app is for and its tile.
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
          manifest,
          for: l.for,
          desk: l.desk,
        },
        false,
      );
    },
    async withdraw(id: string, ok: boolean) {
      await fresh();
      const target = app(id);
      if (!target) throw new PushError(`no app ${id} of yours is in ${city}`);
      if (target.status === "takenDown") throw new PushError(`${city} took ${target.name} down`);
      if ((target.status === "withdrawn") === ok) return;
      const body = withdrawalBody(target.latest.publisher, target.name, ok);
      await ctx.store.write({ type: WITHDRAWAL_TYPE, key: target.name, to: city, body });
      await fresh();
    },
  };
  return { model, app };
}
