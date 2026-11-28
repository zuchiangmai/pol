// A city's state as this device works it out (specs/city.md "Working Out the
// State"): its governance chain and invitations, from the records this device
// holds (checked when they arrived), folded by the same rules the host uses,
// and who held which office when (officeTerms), to judge a record by the
// offices of the time it was signed.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppCity } from "@pol/contract/app";
import {
  CITY_CARD_KEY,
  CITY_CARD_TYPE,
  type City,
  type CityView,
  cardOf,
  type RefreshOptions,
  readCity,
  readCityLocal,
  readCityName,
} from "@pol/contract/city";
import { type Cell, cell, type Source } from "@pol/contract/source";
import { Governance, type Header, INVITE_TYPE, ROLE_TYPE, type Role, recordCid } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { HeldRecord } from "./records.ts";
import { VERSION } from "./version.ts";

// What the contract keeps for an app and the kernel both, given here too.
export { CITY_CARD_KEY, CITY_CARD_TYPE, type City, type CityView, type RefreshOptions, readCity, readCityName };

// ------------------------------------------------------------------ ctx.city

declare module "cordis" {
  interface Context {
    city: CityService;
  }
  interface Events {
    /** A run event: what `ctx.city.now()` answers may have changed (the city's chain was folded again). */
    "city/changed"(): void;
  }
}

export interface CityConfig {
  /** The DID of the city this page is in; empty when it is in none. */
  readonly city: string;
  readonly label: string;
  /**
   * How long, in milliseconds, the city's chain counts as in line with its host after `refresh()` brought it in
   * line: a refresh within that time answers from what this device holds, unless a governance record or an
   * invitation has come since, or the caller asks for the host (`force`). 0: every refresh asks the host.
   */
  readonly freshMs: number;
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

/** The longest refresh() waits for the host before answering with what this device holds. */
export const REFRESH_WAIT_MS = 2000;

/**
 * The one window onto the city for apps (`ctx.city`): an app does not fold
 * the governance chain itself, it asks here, and gets the answer the kernel
 * worked out by the rules of specs/city.md.
 */
export class CityService extends Service implements AppFacing, AppCity {
  static readonly about = { title: "城", summary: "告诉应用现在在哪座城、本人是什么角色", version: VERSION };

  static readonly Config = fields<CityConfig>({
    city: field.string(""),
    label: field.string("本城"),
    freshMs: field.integer(0, 3_600_000, 5_000),
  });

  readonly [appSurface] = ["now", "refresh", "settled", "source"];
  readonly source: Source<CityView>;
  private readonly stateCell: Cell<CityView>;
  private readonly config: CityConfig;
  private readonly governance: Governance;
  private held: City | undefined;
  /** When the city's card on this device says it was closed (zumind 0184); undefined while it is open or unread. */
  private closedAt: number | undefined;
  /** Card readings run one after another, so the last one asked for is the one that stands. */
  private carding: Promise<void> = Promise.resolve();
  /** The city's chain being brought in line with its host, while it is; a second refresh waits on the same one. */
  private syncing: Promise<void> | undefined;
  /** Folds run one after another, so the last one asked for reads the newest records and is the one that stands. */
  private folding: Promise<void> = Promise.resolve();
  /** When the chain was last brought in line with its host, or the host could not be asked; undefined before the first time. */
  private alignedAt: number | undefined;
  /** A governance record or an invitation has come since then: one that arrived, or one written here. */
  private moved = false;
  /** The governance records and invitations this device told of, by CID: one told of again has not come, its delivery or its body has. */
  private readonly told = new Set<string>();

  /** The context this service was made in: its events belong to it, not to a caller. */
  private readonly home: Context;

  constructor(ctx: Context, config: CityConfig) {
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
    // A governance record or an invitation that arrives (or is written here) changes who holds what. It is folded
    // as it arrives, also before any refresh: on a new device a set's records come page by page while the device
    // reads its sets for the first time, and every app reads who holds what from here. A fold reads the whole
    // chain, so it runs once for the records that came together (store/batch), not once for each of them.
    ctx.on("store/batch", (headers) => {
      const governs = (header: Header): boolean =>
        header.to === this.config.city && (header.type === ROLE_TYPE || header.type === INVITE_TYPE);
      // The city signed its card again: it may have closed, or opened again (zumind 0184).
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
            if (local.chain.length === 0 || !chainComplete(roles, invites, this.governance.now())) return;
            this.held = local;
            this.publish();
            this.home.emit("city/changed");
          })
          .catch(() => undefined);
      }
    };
    bootLocalFold();
    // Whether the city is closed is known from this device alone, as soon as its store is there: offline too.
    ctx.inject(["store"], () => {
      void this.readCard().catch(() => undefined);
      bootLocalFold();
    });
    // On a page that keeps several cities (zumind 0157), the page's places read how the person stands in each here.
    ctx.effect(() => ctx.get("places")?.attach(config.city, "city", this) ?? (() => undefined), "city places");
  }

  /** The city as last read. */
  now(): CityView {
    return this.snapshot(this.ctx);
  }

  private snapshot(from: Context = this.home): CityView {
    const me = from.get("keys")?.did();
    const state = this.held?.state;
    const holders = { ...NO_HOLDERS };
    if (state) {
      for (const role of Object.keys(NO_HOLDERS) as Role[]) {
        holders[role] = [...state.roles].filter(([, held]) => held.has(role)).map(([did]) => did);
      }
    }
    return {
      did: this.config.city,
      label: this.config.label,
      me,
      resident: me !== undefined && (state?.residents.has(me) ?? false),
      roles: me === undefined ? [] : [...(state?.roles.get(me) ?? [])],
      residents: [...(state?.residents ?? [])],
      holders,
      terms: [...(this.held?.terms ?? [])],
      loaded: state !== undefined,
      ...(this.closedAt === undefined ? {} : { closed: this.closedAt }),
    };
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
              ]);
            }
            await sync.now({ to: this.config.city, type: "city/*" });
          })().finally(() => {
            this.syncing = undefined;
            this.alignedAt = Date.now();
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

  /**
   * Reads the city's card on this device for when it was closed (zumind 0184), asking the host nothing: a page with
   * no network knows a closed city as well, and one that opened again shows as open once its new card is here.
   */
  private readCard(): Promise<void> {
    this.carding = this.carding
      .then(async () => {
        const store = this.ctx.get("store");
        const city = this.config.city;
        if (!store || city === "") return;
        const held = await store.localQuery({ by: city, to: city, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
        const closed = cardOf(held.find((r) => r.header.by === city)?.body)?.closed;
        if (closed === this.closedAt) return;
        this.closedAt = closed;
        this.publish();
        this.home.emit("city/changed");
      })
      // A card that cannot be read leaves what was known: the next card that arrives reads it again.
      .catch(() => undefined);
    return this.carding;
  }

  /** Whether the chain is to be brought in line with its host before the next answer. */
  private due(): boolean {
    return this.alignedAt === undefined || this.moved || Date.now() - this.alignedAt >= this.config.freshMs;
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
        this.publish();
        this.home.emit("city/changed");
      })
      .catch(() => undefined);
    return this.folding;
  }
}
