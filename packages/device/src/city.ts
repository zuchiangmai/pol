import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppCity } from "@pol/contract/app";
import {
  CITY_CARD_KEY,
  CITY_CARD_TYPE,
  type City,
  type CityView,
  cardOf,
  citySeatMaps,
  type RefreshOptions,
  readCity,
  readCityLocal,
  readCityName,
  resolveCityDid,
  resolveCityRef,
} from "@pol/contract/city";
import { type Cell, cell, type Source } from "@pol/contract/source";
import { Governance, type Header, INVITE_TYPE, ROLE_TYPE, type Role, recordCid, SEAT_STEP_TYPES } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { CityCheckpoint } from "./checkpoint-opfs.ts";
import { deviceClockNow } from "./now.ts";
import type { HeldRecord } from "./records.ts";
import { VERSION } from "./version.ts";

export {
  CITY_CARD_KEY,
  CITY_CARD_TYPE,
  type City,
  type CityView,
  citySeatMaps,
  type RefreshOptions,
  readCity,
  readCityName,
  resolveCityDid,
  resolveCityRef,
};

declare module "cordis" {
  interface Context {
    city: CityService;
  }
  interface Events {
    "city/changed"(): void;
  }
}

export interface CityConfig {
  readonly city: string;
  readonly label: string;
  readonly freshMs: Volatile<number>;
}

const NO_HOLDERS: Record<Role, readonly string[]> = { coordinator: [], curator: [], inviter: [] };

function chainComplete(roles: readonly HeldRecord[], invites: readonly HeldRecord[], governed: ReturnType<Governance["now"]>): boolean {
  if (roles.length === 0) return true;
  const roleIds = new Set(roles.map((r) => r.cid.toString()));
  const inviteIds = new Set(invites.map((i) => i.cid.toString()));
  const { chain, forks } = governed;
  const first = chain[0];
  if (!first?.header.prev.every((p) => inviteIds.has(p.toString()))) return false;
  if (chain.length + forks.length < roles.length) return false;
  return forks.every(
    (f) => f.header.prev.every((p) => inviteIds.has(p.toString())) || f.header.prev.some((p) => roleIds.has(p.toString())),
  );
}

export const REFRESH_WAIT_MS = 2000;

/**
 * The one window onto the city for apps (`ctx.city`): an app does not fold
 * the governance chain itself, it asks here, and gets the answer the kernel
 * worked out by the rules of specs/city.md.
 */
export class CityService extends Service implements AppFacing, AppCity {
  static readonly about = { title: "Cities", summary: "Tell apps the current city and the user’s roles", version: VERSION };

  static readonly Config = fields<CityConfig>({
    city: field.string(""),
    label: field.string("This city"),
    freshMs: field.volatile(field.integer(0, 3_600_000, 5_000)),
  });

  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  private readonly stateCell: Cell<CityView>;
  private readonly config: LiveFields<CityConfig>;
  private readonly governance: Governance;
  private held: City | undefined;
  private hydrated: CityCheckpoint | undefined;
  private hydratedClosed: number | undefined;
  private closedAt: number | undefined;
  private cardName: string | undefined;
  private cardRead = false;
  private disposed = false;
  private carding: Promise<void> = Promise.resolve();
  private syncing: Promise<void> | undefined;
  private folding: Promise<void> = Promise.resolve();
  private alignedAt: number | undefined;
  private moved = false;
  private readonly told = new Set<string>();

  private readonly home: Context;

  constructor(ctx: Context, config: LiveFields<CityConfig>) {
    super(ctx, "city");
    this.home = ctx;
    this.config = config;
    this.governance = new Governance(config.city);
    this.stateCell = cell<CityView>(this.snapshot());
    this.source = {
      getSnapshot: () => this.stateCell.getSnapshot(),
      subscribe: (listener) => this.stateCell.subscribe(listener),
    };
    ctx.on("keys/loaded", () => this.publish());
    ctx.on("keys/unloaded", () => this.publish());
    ctx.on("store/batch", (headers) => {
      const isSeatStep = (type: string): boolean => (SEAT_STEP_TYPES as readonly string[]).includes(type);
      const governs = (header: Header): boolean =>
        header.to === this.config.city && (header.type === ROLE_TYPE || header.type === INVITE_TYPE || isSeatStep(header.type));
      if (headers.some((h) => h.to === this.config.city && h.by === this.config.city && h.type === CITY_CARD_TYPE)) {
        void this.readCard().catch(() => undefined);
      }
      const governing = headers.filter(governs);
      if (governing.length === 0) return;
      for (const header of governing) {
        const id = recordCid(header).toString();
        if (this.told.has(id)) continue;
        this.told.add(id);
        this.moved = true;
      }
      void this.fold().catch(() => undefined);
    });
    let checkpointHydrated = false;
    const hydrateCheckpoint = (): void => {
      if (checkpointHydrated || this.config.city === "") return;
      const store = this.ctx.get("store", false);
      const cp = store && typeof store.checkpoint === "function" ? store.checkpoint() : undefined;
      if (!cp) return;
      checkpointHydrated = true;
      void cp
        .getCity(this.config.city)
        .then((saved) => {
          if (this.disposed || this.held !== undefined || !saved || saved.did !== this.config.city) return;
          this.hydrated = saved;
          if (!this.cardRead && saved.closed !== undefined) this.hydratedClosed = saved.closed;
          this.publish();
          this.home.emit("city/changed");
        })
        .catch(() => undefined);
    };
    let bootFolded = false;
    const bootLocalFold = (): void => {
      if (bootFolded) return;
      const store = this.ctx.get("store", false);
      if (typeof store?.localQuery === "function") {
        bootFolded = true;
        this.folding = this.folding
          .then(async () => {
            if (this.config.city === "") return;
            let roles: HeldRecord[] = [];
            let invites: HeldRecord[] = [];
            const readLocal = store.localQuery.bind(store);
            const local = await readCityLocal(
              {
                query: async (filter) => {
                  const found = await readLocal(filter);
                  if (filter.type === ROLE_TYPE) roles = found;
                  else if (filter.type === INVITE_TYPE) invites = found;
                  return found;
                },
                localQuery: async (filter) => {
                  const found = await readLocal(filter);
                  if (filter.type === ROLE_TYPE) roles = found;
                  else if (filter.type === INVITE_TYPE) invites = found;
                  return found;
                },
              },
              this.config.city,
              this.governance,
            );
            if (
              (local.chain.length === 0 && local.state.openSeats.size === 0 && local.state.seatDids.size === 0) ||
              !chainComplete(roles, invites, this.governance.now())
            ) {
              if (local.chain.length === 0 && this.hydrated !== undefined) {
                const wm = typeof store.currentWatermark === "function" ? store.currentWatermark() : undefined;
                if (this.hydrated.dbEpoch !== undefined && wm?.epoch !== undefined && wm.epoch !== this.hydrated.dbEpoch) {
                  this.hydrated = undefined;
                  this.hydratedClosed = undefined;
                  this.publish();
                  this.home.emit("city/changed");
                  if (typeof store.checkpoint === "function") {
                    void store
                      .checkpoint()
                      ?.deleteCity(this.config.city)
                      .catch(() => undefined);
                  }
                }
              }
              return;
            }
            this.held = local;
            this.hydrated = undefined;
            this.publish();
            this.persistCheckpoint();
            this.home.emit("city/changed");
          })
          .catch(() => undefined);
      }
    };
    hydrateCheckpoint();
    bootLocalFold();
    ctx.inject(["store"], () => {
      hydrateCheckpoint();
      void this.readCard().catch(() => undefined);
      bootLocalFold();
    });
    ctx.effect(
      () => () => {
        this.disposed = true;
      },
      "city.lifecycle",
    );
    ctx.effect(() => ctx.get("places")?.attach(config.city, "city", this) ?? (() => undefined), "city places");
  }

  /** The city as last read. */
  now(): CityView {
    return this.snapshot(this.ctx);
  }

  private snapshot(from: Context = this.home): CityView {
    const me = from.get("keys")?.did();
    const state = this.held?.state;
    const saved = state ? undefined : this.hydrated;
    const closed = this.cardRead ? this.closedAt : (this.closedAt ?? this.hydratedClosed);
    const holders = { ...NO_HOLDERS };
    if (state) {
      for (const role of Object.keys(NO_HOLDERS) as Role[]) {
        holders[role] = [...state.roles].filter(([, held]) => held.has(role)).map(([did]) => did);
      }
    } else if (saved) {
      for (const role of Object.keys(NO_HOLDERS) as Role[]) holders[role] = [...saved.holders[role]];
    }
    const residents = state ? [...state.residents] : saved ? [...saved.residents] : [];
    const roles =
      me === undefined
        ? []
        : state
          ? [...(state.roles.get(me) ?? [])]
          : saved
            ? (Object.keys(NO_HOLDERS) as Role[]).filter((role) => saved.holders[role].includes(me))
            : [];
    const seatMaps = state
      ? citySeatMaps(state)
      : {
          ...(saved?.seatDids && Object.keys(saved.seatDids).length > 0 ? { seatDids: { ...saved.seatDids } } : {}),
          ...(saved?.openSeats && Object.keys(saved.openSeats).length > 0 ? { openSeats: { ...saved.openSeats } } : {}),
        };
    const label =
      (this.config.label === "" || this.config.label === "This city") && this.cardName !== undefined ? this.cardName : this.config.label;
    return {
      did: this.config.city,
      label,
      me,
      resident: me !== undefined && (state ? state.residents.has(me) : (saved?.residents.includes(me) ?? false)),
      roles,
      residents,
      holders,
      terms: [...(this.held?.terms ?? saved?.terms ?? [])],
      ...seatMaps,
      loaded: state !== undefined || saved !== undefined,
      ...(closed === undefined ? {} : { closed }),
    };
  }

  private persistCheckpoint(): void {
    if (this.disposed || this.held === undefined || this.config.city === "") return;
    const store = this.ctx.get("store", false);
    const cp = store && typeof store.checkpoint === "function" ? store.checkpoint() : undefined;
    if (!store || !cp) return;
    if (typeof store.isLeader === "function" && !store.isLeader()) return;
    const snap = this.snapshot();
    const wm = typeof store.currentWatermark === "function" ? store.currentWatermark() : undefined;
    void cp
      .putCity({
        did: this.config.city,
        residents: snap.residents,
        holders: snap.holders,
        terms: snap.terms ?? [],
        ...(snap.seatDids === undefined ? {} : { seatDids: snap.seatDids }),
        ...(snap.openSeats === undefined ? {} : { openSeats: snap.openSeats }),
        ...(snap.closed === undefined ? {} : { closed: snap.closed }),
        ...(wm?.epoch === undefined ? {} : { dbEpoch: wm.epoch }),
        updatedAt: deviceClockNow(this.home),
      })
      .catch(() => undefined);
  }

  private publish(): void {
    const prev = this.stateCell.getSnapshot();
    const next = this.snapshot();
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    this.stateCell.set(next);
  }

  /**
   * Works out the city's state again from what this device holds, after bringing its chain in line with its host
   * when that is due and the host can be reached. It is due when it was not done for `freshMs`, when a governance
   * record or an invitation has come since (one the person wrote here too, which the host may have answered with
   * records of its own), and when the caller says `force`. Between those the chain is kept in line by ctx.sync,
   * as every set is, and what arrives is folded as it arrives: an app that reads on every change of the store does
   * not ask the host on every change.
   *
   * It waits for the host at most REFRESH_WAIT_MS: on a new device the sets are still being read for the first
   * time, which can take a while, and an app that reads on every change should not show nothing meanwhile. What
   * this device holds is folded first; what arrives later is folded as it arrives (the store/batch listener), and
   * apps read again when the store tells them of it.
   */
  async refresh(options: RefreshOptions = {}): Promise<CityView> {
    if (options.force === true)
      void this.home
        .get("host")
        ?.refresh()
        .catch(() => undefined);
    if (this.config.city !== "") {
      if (this.held === undefined) await this.folding.catch(() => undefined);
      const sync = this.ctx.get("sync");
      const store = this.ctx.get("store");
      if (sync && (options.force === true || this.syncing !== undefined || this.due())) {
        if (this.syncing === undefined) {
          this.syncing = (async () => {
            if (store && typeof store.want === "function") {
              await Promise.all([
                store.want({ to: this.config.city, type: ROLE_TYPE }).catch(() => undefined),
                store.want({ to: this.config.city, type: INVITE_TYPE }).catch(() => undefined),
                store.want({ to: this.config.city, type: "seat/*" }).catch(() => undefined),
              ]);
            }
            await Promise.all([sync.now({ to: this.config.city, type: "city/*" }), sync.now({ to: this.config.city, type: "seat/*" })]);
          })().finally(() => {
            this.syncing = undefined;
            this.alignedAt = deviceClockNow(this.home);
            this.moved = false;
          });
        }
        const pending = this.syncing;
        if (options.force === true || this.held === undefined) {
          const caught = pending.catch(() => undefined);
          await Promise.race([caught, new Promise<void>((resolve) => setTimeout(resolve, REFRESH_WAIT_MS))]);
          await this.fold();
        } else {
          await this.fold();
          void pending.then(
            () => this.fold(),
            () => undefined,
          );
        }
      } else {
        await this.fold();
      }
    }
    return this.now();
  }

  /**
   * The city as this device holds it, once what has arrived here is folded, asking the host nothing. A model reads
   * again with this when its records change: a governance record that came in the same batch is folded first
   * (the store tells this service of a batch before it tells the apps' watchers), and aligning with the host is
   * the sync service's work, not a reading's.
   */
  async settled(): Promise<CityView> {
    await Promise.all([this.folding, this.carding]);
    return this.now();
  }

  /**
   * The city's chain and state as this device holds it, once what has arrived here is folded, as `settled` waits for;
   * the host is asked nothing. It is worked out here once for every plugin that asks (passport, push, workshop, the city bar),
   * not by each. Undefined until this service has folded the chain on its own (a governance record arrived, or a
   * refresh): asking does not fold it, since what it folds is how the person stands in the city for the page's
   * places, which keep a city in line while the person lives there.
   */
  async town(): Promise<City | undefined> {
    await this.folding.catch(() => undefined);
    return this.held;
  }

  private readCard(): Promise<void> {
    this.carding = this.carding
      .then(async () => {
        const store = this.ctx.get("store");
        const city = this.config.city;
        if (!store || city === "") return;
        const held = await store.localQuery({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
        const card = cardOf(held.find((r) => r.header.by === city)?.body);
        const closed = card?.closed;
        const cardName = card?.name.trim() || undefined;
        const prevClosed = this.cardRead ? this.closedAt : (this.closedAt ?? this.hydratedClosed);
        const prevCardName = this.cardName;
        this.cardRead = true;
        this.hydratedClosed = undefined;
        this.closedAt = closed;
        this.cardName = cardName;
        if (closed === prevClosed && cardName === prevCardName) return;
        this.publish();
        this.persistCheckpoint();
        this.home.emit("city/changed");
      })
      .catch(() => undefined);
    return this.carding;
  }

  private due(): boolean {
    return this.alignedAt === undefined || this.moved || deviceClockNow(this.home) - this.alignedAt >= readLive(this.config.freshMs);
  }

  private fold(): Promise<void> {
    this.folding = this.folding
      .then(async () => {
        const store = this.ctx.get("store", false);
        if (!store || this.config.city === "") return;
        let roles: HeldRecord[] = [];
        let invites: HeldRecord[] = [];
        const readLocal = typeof store.localQuery === "function" ? store.localQuery.bind(store) : store.query.bind(store);
        const town = await readCityLocal(
          {
            query: async (filter) => {
              const found = await readLocal(filter);
              if (filter.type === ROLE_TYPE) roles = found;
              else if (filter.type === INVITE_TYPE) invites = found;
              return found;
            },
            localQuery: async (filter) => {
              const found = await readLocal(filter);
              if (filter.type === ROLE_TYPE) roles = found;
              else if (filter.type === INVITE_TYPE) invites = found;
              return found;
            },
          },
          this.config.city,
          this.governance,
        );
        if (!chainComplete(roles, invites, this.governance.now())) return;
        this.held = town;
        this.hydrated = undefined;
        this.publish();
        this.persistCheckpoint();
        this.home.emit("city/changed");
      })
      .catch(() => undefined);
    return this.folding;
  }
}
