// A city's state as this device works it out (specs/city.md "Working Out the
// State"): its governance chain and invitations, from the records this device
// holds (checked when they arrived), folded by the same rules the host uses,
// and who held which office when (officeTerms), to judge a record by the
// offices of the time it was signed.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import {
  type CityState,
  cityState,
  type GovernanceRecord,
  type Header,
  INVITE_TYPE,
  type Invitation,
  type OfficeTerm,
  officeTerms,
  orderChain,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  type Role,
  recordCid,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import type { RecordClient } from "./records.ts";
import { VERSION } from "./version.ts";

export interface City {
  readonly did: string;
  readonly chain: readonly GovernanceRecord[];
  readonly state: CityState;
  /** Who held which office when. */
  readonly terms: readonly OfficeTerm[];
}

/** The city's own record of what it is called (pol's type, zumind 0110; the host signs it as the city, packages/host cities.ts). */
export const CITY_CARD_TYPE = "pol/city";
export const CITY_CARD_KEY = "card";

/**
 * What a city calls itself: the name in the pol/city record the city signed,
 * read from its host and checked here like any record. Undefined when the
 * city has signed none, or none that checks.
 */
export async function readCityName(store: RecordClient, did: string): Promise<string | undefined> {
  const records = await store.query({ by: did, to: did, type: CITY_CARD_TYPE, key: CITY_CARD_KEY });
  const card = records.find((r) => r.header.by === did && r.header.key === CITY_CARD_KEY);
  const name = card?.body?.name;
  return typeof name === "string" && name !== "" ? name : undefined;
}

export async function readCity(store: RecordClient, did: string): Promise<City> {
  const [roles, invites] = await Promise.all([
    store.query({ to: did, type: ROLE_TYPE, all: true }),
    store.query({ to: did, type: INVITE_TYPE }),
  ]);
  const records: GovernanceRecord[] = roles.map((r) => ({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) }));
  const invitations: Invitation[] = [];
  for (const r of invites) {
    const hash = r.body && parseInviteBody(r.body);
    if (hash) invitations.push({ cid: r.cid, header: r.header, hash });
  }
  const { chain } = orderChain(records);
  return { did, chain, state: cityState(did, chain, invitations), terms: officeTerms(did, chain, invitations) };
}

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

export interface RefreshOptions {
  /**
   * Bring the chain in line with the host now, however lately that was done: for a caller that is about to act on
   * what the host holds (who holds an office now), not for one that draws.
   */
  readonly force?: boolean;
}

/** What an app may know of where it runs: the city, the person, and who holds which office. Plain data. */
export interface CityView {
  readonly did: string;
  readonly label: string;
  /** The person on this device; undefined while no identity is unlocked. */
  readonly me: string | undefined;
  readonly resident: boolean;
  /** The offices the person holds in this city. */
  readonly roles: readonly Role[];
  readonly residents: readonly string[];
  readonly holders: Readonly<Record<Role, readonly string[]>>;
  /**
   * Who held which office when (officeTerms; heldAt reads it), to judge a record by the offices of the time it was
   * signed. ctx.city always gives it (empty until the chain has been read); a view made by hand without the chain
   * leaves it out, and then only `holders`, the offices now, is known.
   */
  readonly terms?: readonly OfficeTerm[];
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
}

const NO_HOLDERS: Record<Role, readonly string[]> = { coordinator: [], curator: [], inviter: [] };

/** The longest refresh() waits for the host before answering with what this device holds. */
export const REFRESH_WAIT_MS = 2000;

/**
 * The one window onto the city for apps (`ctx.city`): an app does not fold
 * the governance chain itself, it asks here, and gets the answer the kernel
 * worked out by the rules of specs/city.md.
 */
export class CityService extends Service implements AppFacing {
  static readonly about = { title: "城", summary: "告诉应用现在在哪座城、本人是什么角色", version: VERSION };

  static readonly Config = fields<CityConfig>({
    city: field.string(""),
    label: field.string("本城"),
    freshMs: field.integer(0, 3_600_000, 5_000),
  });

  readonly [appSurface] = ["now", "refresh", "settled"];
  private readonly config: CityConfig;
  private held: City | undefined;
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
    // A governance record or an invitation that arrives (or is written here) changes who holds what. It is folded
    // as it arrives, also before any refresh: on a new device a set's records come page by page while the device
    // reads its sets for the first time, and every app reads who holds what from here. A fold reads the whole
    // chain, so it runs once for the records that came together (store/batch), not once for each of them.
    ctx.on("store/batch", (headers) => {
      const governs = (header: Header): boolean =>
        header.to === this.config.city && (header.type === ROLE_TYPE || header.type === INVITE_TYPE);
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
    // On a page that keeps several cities (zumind 0157), the page's places read how the person stands in each here.
    ctx.effect(() => ctx.get("places")?.attach(config.city, "city", this) ?? (() => undefined), "city places");
  }

  /** The city as last read. */
  now(): CityView {
    const me = this.ctx.get("keys")?.did();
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
    };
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
      const sync = this.ctx.get("sync");
      if (sync && (options.force === true || this.syncing !== undefined || this.due())) {
        this.syncing ??= sync.now({ to: this.config.city, type: "city/*" }).finally(() => {
          this.syncing = undefined;
          // What this brought was told of while it ran: it has not come since.
          this.alignedAt = Date.now();
          this.moved = false;
        });
        const caught = this.syncing.catch(() => undefined);
        await Promise.race([caught, new Promise<void>((resolve) => setTimeout(resolve, REFRESH_WAIT_MS))]);
      }
      // Whatever the host did, what this device holds now is folded before answering.
      await this.fold();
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
    await this.folding;
    return this.now();
  }

  /** Whether the chain is to be brought in line with its host before the next answer. */
  private due(): boolean {
    return this.alignedAt === undefined || this.moved || Date.now() - this.alignedAt >= this.config.freshMs;
  }

  private fold(): Promise<void> {
    this.folding = this.folding.then(
      async () => {
        const store = this.ctx.get("store");
        if (!store || this.config.city === "") return;
        this.held = await readCity(store, this.config.city);
        this.home.emit("city/changed");
      },
      () => undefined,
    );
    return this.folding;
  }
}
