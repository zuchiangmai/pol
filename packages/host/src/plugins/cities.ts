// host-cities (ARCHITECTURE.md "Kernel and default plugins"; specs/city.md): a city's governance
// chain and the state worked out from it, `ctx.cities`. The chain checks run
// on the `records/check` capability event, in the same step as keeping the
// record, so two records can never both follow the city's latest one.
//
// With a key file, the host is also the operator of one city (specs/city.md:
// "the host that runs it" holds the city's keys). In development and the
// preview it can make the city's DID, with the `pol` city entry. Under the
// "open" policy the city admits every join at once (rule 2); "manual" leaves
// admission to coordinators; the city's card says which (set at first from
// the config, then by coordinators in 大使馆). The operator's config also says what the city is
// called (`name`) and whom the city makes coordinator (`appoint`, zumind
// 0141): the city signs for each of them once, admitting the join of one who
// waits, which is how a city gets its first coordinator.
//
// The city's card is a record too: the city signs a pol/city record (key
// "card", body { name, tagline?, about?, logo?, admit?, listed?, asked?, closed? }, @pol/contract city.ts CardBody) to itself, so a naming
// or a renaming is in the city's own records, with its time, and goes wherever the
// city's records go. The config's `name` names a city that has no name yet,
// and its `admit` is the card's admission while the card says none: the city
// signs it onto the card at the start, so what a page shows is a record.
// After that the coordinators keep the card in 大使馆: a coordinator in office
// signs pol/card to the city with the fields to change, and the city signs
// its card again with them (`asked` is the time of the newest pol/card it
// took, so one written earlier and delivered later changes nothing).
// `listed: false` takes the city off the public list (zumind 0153, V0.2's
// 公开本城); a card without it is listed, so turning it back on drops the field.
// `tagline` (zumind 0180) is a few words after the name on the city's home page's title; a card without it has none.
// `closed` (zumind 0184) is when a coordinator closed the city: a closed city can be viewed and not changed, so the
// host keeps no new record written to it but the city's own and a coordinator's pol/card (`check`), and of a pol/card
// takes only one that opens the city again, which drops the field. What it holds it still gives out.
// pol-city (pol's own endpoint, zumind 0110) says which city this host runs,
// the name, tagline and description the city last signed, whether it is listed and when it was closed, so
// a page on any hostname finds it and the city index knows whether to list it.
//
// The city is a user like anyone (zumind 0158): what it signs is delivered,
// kept in its own person store and announced on zu-live like any record. Its
// public data is the records written to it, its own among them, found through
// the city-wide catalog; this row keeps nothing of its own for that.
//
// A page keeps a city by its DID and finds its host through the directory
// (zumind 0157): the city's DID document says the host's address (`endpoint`,
// the `pol` entry) and the city's handle (`handle`, zu://<handle>). The
// genesis carries both; on every start the city's latest operation is compared
// with the config and, where they differ, the city signs one update with its
// rotation key (city-did.ts). A directory that cannot be reached does not hold
// the start: the host asks again later, waiting longer each time. While the
// row is loaded, zu-did answers the city's DID for its handle.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
import { CARD_ASK_TYPE, type CardBody, CITY_CARD_KEY, CITY_CARD_TYPE, cardChange, cardOf } from "@pol/contract/city";
import {
  bodyCid,
  CHAIN_SKEW_MS,
  Cid,
  type CityState,
  createGenesis,
  decode,
  decodeHeader,
  fromHex,
  Governance,
  type GovernanceRecord,
  type Governed,
  type Header,
  hasRole,
  INVITE_TYPE,
  type Invitation,
  isHandle,
  nextAt,
  normalizeHandle,
  type OfficeTerm,
  parseInviteBody,
  parseRoleBody,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  sortPrev,
  submitOperation,
  toHex,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { alignCityDocument, DirectoryBusy } from "../city-did.ts";
import { deliver, type Stat } from "../deliver.ts";
import type { PersonStore } from "../person.ts";
import { CORS } from "../respond.ts";
import type { Storage } from "../storage.ts";

declare module "cordis" {
  interface Context {
    cities: CitiesService;
  }
}

export interface CitiesConfig {
  /** Where the city's keys are kept; none, this host operates no city. */
  readonly keyFile: string | undefined;
  /** Make the city's DID when there is no key file yet: development and the preview only. */
  readonly create: boolean;
  /** The origin of the city's domain, for its `pol` entry. */
  readonly endpoint: string | undefined;
  /** The city's handle, such as polis.exe.xyz, lowercase: zu://<handle> in its DID document, and answered at zu-did. */
  readonly handle: string | undefined;
  /** "open": the city admits every join at once; "manual": coordinators admit. The card's while it says none; coordinators change it after. */
  readonly admit: string;
  /** What the operator calls the city while it has no name; after that coordinators rename it (pol/card). Empty: no name from the config. */
  readonly name: string;
  /** People the city makes coordinator, once each (specs/city.md rule 2): how a city gets its first one. */
  readonly appoint: readonly string[];
}

/** A handle (specs/map.md), such as polis.exe.xyz; written lowercase, as a zu:// URI carries it. */
function handle(): Field<string> {
  const text = field.string();
  return (value) => {
    const v = text(value);
    if (!isHandle(v)) throw new ConfigIssue(`${JSON.stringify(v)} is not a handle such as "polis.exe.xyz"`);
    return normalizeHandle(v);
  };
}

/** The first wait before asking an unreachable directory again, and the longest: each wait doubles the one before. */
const DIRECTORY_RETRY_MS = 200;
const DIRECTORY_RETRY_MAX_MS = 5 * 60_000;

/** How the city's DID document was brought in line with the config (city-did.ts). */
export type DocumentOutcome = "same" | "updated" | "refused" | "closed";

export { CARD_ASK_TYPE, CARD_LIMITS, type CardBody, type CardChange, CITY_CARD_KEY, CITY_CARD_TYPE, cardChange } from "@pol/contract/city";

/**
 * What pol-city answers: the city this host runs, the name the city last signed ("" when it has signed none), its
 * tagline and description when the card has them, whether it is on the public list (false only when the card
 * says so), and when it was closed, while it is (zumind 0184).
 */
export interface CityCard {
  readonly did: string;
  readonly name: string;
  readonly tagline?: string;
  readonly about?: string;
  readonly listed: boolean;
  readonly closed?: number;
}

interface CityKeys {
  did: string;
  secret: string;
  rotation: { curve: "p256"; secret: string };
}

export class CityError extends Error {
  override name = "CityError";
}

export default class CitiesService extends Service {
  static readonly inject = ["records"];
  static readonly Config = fields<CitiesConfig>({
    keyFile: field.optional(field.string()),
    create: field.boolean(false),
    endpoint: field.optional(field.string()),
    handle: field.optional(handle()),
    admit: field.string("manual"),
    name: field.string(""),
    appoint: field.strings([]),
  });

  private readonly storage: Storage;
  private readonly config: CitiesConfig;
  private operated: { did: string; signer: Signer } | undefined;
  /** What the city signs goes one after another: each record follows the chain's latest. */
  private work: Promise<void> = Promise.resolve();
  /**
   * Each city's governance as last worked out, kept between records: every record that is kept asks whether its
   * writer is a resident (garden's allowance, services' "who"), and the chain changes only when a city/role or
   * city/invite record to the city, or the body of one, reaches the host. What came since is taken then, and a
   * record that extends the chain is applied to the state so far (Governance).
   */
  private readonly kept = new Map<string, Kept>();
  /** The card as `card` last read it, and the catalog's version of the city's pol/city records it was read at. */
  private cardKept: { readonly stamp: number; readonly card: CardBody | undefined } | undefined;
  private closed = false;
  /** How bringing the city's DID document in line ended; pending while the directory is asked again. */
  private documented: Promise<DocumentOutcome> = Promise.resolve("same");

  constructor(
    ctx: Context,
    config: CitiesConfig = {
      keyFile: undefined,
      create: false,
      endpoint: undefined,
      handle: undefined,
      admit: "manual",
      name: "",
      appoint: [],
    },
  ) {
    super(ctx, "cities");
    if (config.admit !== "open" && config.admit !== "manual") throw new CityError(`admit is open or manual, not ${config.admit}`);
    this.storage = ctx.records.storage;
    this.config = config;
    ctx.on("records/check", (header, cid) => this.check(header, cid, Date.now()));
    ctx.on("records/kept", (header, cid) => {
      const city = this.operated?.did;
      if (header.type === CARD_ASK_TYPE && header.to === city && header.by !== city) {
        setTimeout(() => void this.queue(() => this.takeCard(header)), 0);
        return;
      }
      if (header.type !== ROLE_TYPE || header.to !== city || header.by === city) return;
      // Once the delivery that brought the record has returned.
      setTimeout(
        () =>
          void this.queue(async () => {
            if (this.admitsAll()) await this.admit(header, cid);
            await this.appoint();
          }),
        0,
      );
    });
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    if (this.config.keyFile === undefined) return;
    const keys = await this.keys(resolve(this.config.keyFile));
    this.operated = {
      did: keys.did,
      signer: secretKeySigner(fromHex(keys.secret)),
    };
    const http = this.ctx.get("http");
    if (http) {
      yield http.mount({
        path: "pol-city",
        methods: ["GET"],
        handle: async () => {
          const card = this.card();
          const answer: CityCard = {
            did: keys.did,
            name: card?.name ?? "",
            ...(card?.tagline !== undefined ? { tagline: card.tagline } : {}),
            ...(card?.about !== undefined ? { about: card.about } : {}),
            listed: card?.listed !== false,
            ...(card?.closed !== undefined ? { closed: card.closed } : {}),
          };
          return new Response(JSON.stringify(answer), {
            status: 200,
            headers: { "content-type": "application/json", ...CORS },
          });
        },
      });
    }
    const did = this.ctx.get("did");
    if (did && this.config.handle !== undefined) yield did.handles.hold(this.config.handle, keys.did);
    this.ctx.logger("cities").info("operating %s (admission: %s)", keys.did, this.config.admit);
    const stop = new AbortController();
    yield () => {
      this.closed = true;
      stop.abort();
    };
    void this.queue(() => this.nameAtStart());
    if (this.config.appoint.length > 0) void this.queue(() => this.appointAtStart());
    if (did)
      this.documented = this.keepDocument(did.directory, keys, stop.signal).catch((err: unknown) => {
        // Such as a rotation key in the key file that is not one.
        const message = err instanceof Error ? err.message : String(err);
        this.ctx.logger("cities").warn("the city's DID document was not brought in line with the config: %s", message);
        return "refused" as const;
      });
  }

  /**
   * Brings the city's DID document in line with the config (city-did.ts): one
   * update when they differ, nothing when they match. While the directory
   * cannot be reached, asks again after DIRECTORY_RETRY_MS, doubling up to
   * DIRECTORY_RETRY_MAX_MS, until it answers or the row is unloaded.
   */
  private async keepDocument(directory: string, keys: CityKeys, stop: AbortSignal): Promise<DocumentOutcome> {
    const log = this.ctx.logger("cities");
    const wish = { endpoint: this.config.endpoint, handle: this.config.handle };
    if (wish.endpoint === undefined && wish.handle === undefined) return "same";
    if (keys.rotation?.secret === undefined) {
      log.warn("the city's key file has no rotation key: its DID document is left as it is");
      return "refused";
    }
    const rotation = rotationKey(keys.rotation.curve, fromHex(keys.rotation.secret));
    for (let wait = DIRECTORY_RETRY_MS; !this.closed; wait = Math.min(wait * 2, DIRECTORY_RETRY_MAX_MS)) {
      try {
        const sent = await alignCityDocument({ directory, did: keys.did, rotation, wish, stop });
        if (!sent) return "same";
        log.info(
          "the city's DID document now gives %s",
          [
            ...(sent.changes.services ? [`the host ${wish.endpoint}`] : []),
            ...(sent.changes.alsoKnownAs ? [`the handle ${wish.handle}`] : []),
          ].join(" and "),
        );
        return "updated";
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (this.closed) break;
        if (!(err instanceof DirectoryBusy)) {
          log.warn("the city's DID document was not brought in line with the config: %s", message);
          return "refused";
        }
        log.warn("the directory could not be reached to check the city's DID document (%s); asking again in %d ms", message, wait);
        // Ended early when the row is unloaded.
        await sleep(wait, undefined, { signal: stop }).catch(() => undefined);
      }
    }
    return "closed";
  }

  /** How bringing the city's DID document in line with the config ended at this start; pending while the directory is asked again. */
  documentSettled(): Promise<DocumentOutcome> {
    return this.documented;
  }

  /** The card of the city this host operates: the pol/city record its path refers to now. */
  card(): CardBody | undefined {
    const city = this.operated?.did;
    const store = city === undefined ? undefined : this.storage.existing(city);
    if (!store) return undefined;
    // Read again only once a pol/city record to the city, or the body of one, has reached the host: `check` asks
    // whether the city is closed for every record it is handed.
    const stamp = this.storage.catalog.version(store.did, CITY_CARD_TYPE);
    if (this.cardKept?.stamp === stamp) return this.cardKept.card;
    const { refersTo } = resolvePath(store.atPath(CITY_CARD_TYPE, CITY_CARD_KEY), this.storage.lookup);
    const card = cardOf((refersTo && bodyOf(store, refersTo.header)) ?? undefined);
    this.cardKept = { stamp, card };
    return card;
  }

  /** When the city this host operates was closed (zumind 0184); undefined while it is open. */
  closedAt(): number | undefined {
    return this.card()?.closed;
  }

  /** What the city this host operates is called: the name on its card. */
  cityName(): string | undefined {
    return this.card()?.name;
  }

  /** How the city admits joins: its card's word, else the config's. */
  admission(): "open" | "manual" {
    return (this.card()?.admit ?? this.config.admit) === "open" ? "open" : "manual";
  }

  /** Whether the city admits every join at once. */
  admitsAll(): boolean {
    return this.admission() === "open";
  }

  /**
   * The operator's name for a city that has none yet, signed by the city: the
   * record is the naming. A city with a name keeps it; coordinators rename it.
   * True when the city's keys could not be checked just now.
   */
  private async rename(): Promise<boolean> {
    const name = this.config.name;
    const card = this.card();
    const admit = this.config.admit === "open" ? "open" : "manual";
    if (!this.operated) return false;
    // A named card that says no admission yet: the config's goes on it, so the page reads it from a record.
    if (card !== undefined && card.admit === undefined)
      return (await this.put(CITY_CARD_TYPE, CITY_CARD_KEY, { ...card, admit })) === "busy";
    if (name === "" || card?.name === name) return false;
    if (card !== undefined) {
      this.ctx.logger("cities").info("the city is called %s; the config's name %s only names a city that has none", card.name, name);
      return false;
    }
    const word = await this.put(CITY_CARD_TYPE, CITY_CARD_KEY, { name, admit });
    if (word === "ok") this.ctx.logger("cities").info("the city is called %s", name);
    else if (word !== "busy") this.ctx.logger("cities").warn("the city's name was not kept: %s", word);
    return word === "busy";
  }

  /**
   * A coordinator's pol/card, kept: the city signs its card again with the
   * fields it changes, unless the signer holds no coordinator's office now or
   * the city has already taken a pol/card written after it.
   */
  private async takeCard(header: Header): Promise<void> {
    const operated = this.operated;
    if (!operated) return;
    const log = this.ctx.logger("cities");
    const store = this.storage.existing(header.by);
    const change = cardChange(store && bodyOf(store, header));
    if (!change) return void log.warn("a card from %s asks for nothing a card takes", header.by);
    if (!hasRole(this.state(operated.did), header.by, "coordinator")) return;
    const card = this.card();
    const at = Number(header.at);
    if (card?.asked !== undefined && at <= card.asked) return;
    // A closed city's card changes only to open the city again (zumind 0184), and then with what else the word asks.
    if (card?.closed !== undefined && change.closed !== false)
      return void log.info("the city is closed: a card from %s that does not open it changes nothing", header.by);
    const next: Record<string, string | number | boolean> = { name: change.name ?? card?.name ?? "" };
    const tagline = change.tagline ?? card?.tagline ?? "";
    const about = change.about ?? card?.about ?? "";
    const logo = change.logo ?? card?.logo ?? "";
    const admit = change.admit ?? card?.admit;
    const listed = change.listed ?? card?.listed !== false;
    if (tagline !== "") next.tagline = tagline;
    if (about !== "") next.about = about;
    if (logo !== "") next.logo = logo;
    if (admit !== undefined) next.admit = admit;
    // Listed is the default: only being off the list is written.
    if (!listed) next.listed = false;
    // Closed at the time of the word that closed it; closed again, the first time stays. Open is the default: only being closed is written.
    const closed = change.closed === undefined ? card?.closed : change.closed ? (card?.closed ?? at) : undefined;
    if (closed !== undefined) next.closed = closed;
    next.asked = at;
    if (next.name === "") return void log.warn("a card from %s gives a city with no name no name", header.by);
    const word = await this.put(CITY_CARD_TYPE, CITY_CARD_KEY, next);
    if (word === "ok") log.info("the city's card was changed by %s", header.by);
    else log.warn("the city's card was not kept: %s", word);
    // Opened to every join: the joins that wait are admitted now, as a new one would be.
    if (word === "ok" && change.admit === "open") await this.admitWaiting();
  }

  /** At the start the directory may be starting too, as in the dev profile: try for a few seconds. */
  private async nameAtStart(): Promise<void> {
    for (let attempt = 0; attempt < 50 && !this.closed; attempt++) {
      if (!(await this.rename())) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** The city this host operates, if any. */
  city(): string | undefined {
    return this.operated?.did;
  }

  /** The origin of the city's domain, as the config's `endpoint` gives it (the `pol` entry): where its page is. */
  site(): string | undefined {
    return this.config.endpoint;
  }

  /**
   * Signs a record as the city, to the city, at `key`, replacing what the city
   * holds there (specs/record.md: `prev` lists it, `at` comes after it), and
   * keeps it. For what coordinators or curators handed to the city's host,
   * such as the automatic intake (sola-intake.ts); never a governance record,
   * which goes through the chain. Answers the host's word for it.
   */
  async put(type: string, key: string, body: ValueMap): Promise<Stat> {
    const operated = this.operated;
    const did = this.ctx.get("did");
    if (type === ROLE_TYPE || type === INVITE_TYPE) throw new CityError(`${type} records are signed through the chain`);
    if (!operated || !did || this.closed) return "busy";
    const held = this.storage.existing(operated.did)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, this.storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const signed = await signRecord(
      {
        by: operated.did,
        to: operated.did,
        type,
        key,
        at: nextAt(
          Date.now(),
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length === 0 ? {} : { prev }),
        body: bodyCid(body),
      },
      operated.signer,
    );
    const stat = await deliver(
      { storage: this.storage, keys: did.resolver, live: this.ctx.records.live, check: (h, c) => this.check(h, c, Date.now()) },
      { recs: [signed], blocks: { [bodyCid(body).toString()]: body } },
    );
    return stat[recordCid(signed).toString()] ?? "bad";
  }

  /** Done when everything the city had to sign so far is signed or has failed. */
  settled(): Promise<void> {
    return this.work;
  }

  /** Runs after everything the city was already signing; a failure is logged and the next task still runs. */
  private queue(task: () => Promise<unknown>): Promise<void> {
    this.work = this.work
      .then(async () => {
        if (!this.closed) await task();
      })
      .catch((err: unknown) =>
        this.ctx.logger("cities").warn("the city could not sign: %s", err instanceof Error ? err.message : String(err)),
      );
    return this.work;
  }

  private async keys(file: string): Promise<CityKeys> {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as CityKeys;
    if (!this.config.create) throw new CityError(`no city keys at ${file}`);
    const did = this.ctx.get("did");
    if (!did) throw new CityError("making a city needs the did service");
    const secret = randomSecretKey();
    const rotationSecret = randomRotationSecret("p256");
    const services = this.config.endpoint === undefined ? {} : { pol: { type: "city", endpoint: this.config.endpoint } };
    const { did: city, op } = await createGenesis({
      rotation: rotationKey("p256", rotationSecret),
      zuKeys: [secretKeySigner(secret).pub],
      handles: this.config.handle === undefined ? [] : [this.config.handle],
      services,
    });
    // The directory may be starting too, as in the dev profile: try again for a few seconds.
    for (let attempt = 0; ; attempt++) {
      try {
        await submitOperation(did.directory, city, op);
        break;
      } catch (err) {
        if (!(err instanceof TypeError) || attempt >= 50) throw err;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const keys: CityKeys = {
      did: city,
      secret: toHex(secret),
      rotation: { curve: "p256", secret: toHex(rotationSecret) },
    };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
    this.ctx.logger("cities").info("made the city %s; its keys are in %s", city, file);
    return keys;
  }

  /**
   * Signs a governance record as the city (rule 2), after the chain's latest
   * record and the records it acts on, and keeps it. Answers the host's word
   * for it; "busy" when the city's own keys could not be read just now.
   */
  private async sign(body: ValueMap, key: string, acts: readonly Cid[] = []): Promise<Stat> {
    const operated = this.operated;
    const did = this.ctx.get("did");
    if (!operated || !did) return "busy";
    for (let attempt = 0; ; attempt++) {
      const latest = this.chain(operated.did).chain.at(-1)?.cid;
      const prev = latest ? [latest, ...acts.filter((c) => !c.equals(latest))] : [...acts];
      // After the records it follows (specs/record.md "Time"): a join may be signed in this very millisecond, or by a clock ahead of the host's.
      const at = nextAt(
        Date.now(),
        prev.flatMap((c) => this.storage.atOf(c) ?? []),
      );
      const signed = await signRecord(
        { by: operated.did, to: operated.did, type: ROLE_TYPE, key, at, prev, body: bodyCid(body) },
        operated.signer,
      );
      const stat = await deliver(
        {
          storage: this.storage,
          keys: did.resolver,
          // The city's own record is announced like anyone's, so that a device waiting for it hears of it (zu-live).
          live: this.ctx.records.live,
          check: (h, c) => this.check(h, c, Date.now()),
        },
        { recs: [signed], blocks: { [bodyCid(body).toString()]: body } },
      );
      const word = stat[recordCid(signed).toString()] ?? "bad";
      // Someone's record reached the chain in between (specs/city.md "The Chain", step 3): sign again, after it.
      if (word !== "stale" || attempt >= 3) return word;
    }
  }

  /** Under the open policy: every join on the chain that waits is admitted, oldest first. */
  private async admitWaiting(): Promise<void> {
    const operated = this.operated;
    if (!operated) return;
    for (const r of this.chain(operated.did).chain) {
      if (r.header.by !== r.body?.who || r.body.kind !== "resident" || !r.body.ok) continue;
      if (this.state(operated.did).residents.has(r.header.by)) continue;
      await this.admit(r.header, r.cid);
    }
  }

  /** Under the open policy: the city admits a join it has just kept (rule 2). */
  private async admit(header: Header, cid: Cid): Promise<void> {
    const operated = this.operated;
    if (!operated) return;
    const store = this.storage.existing(header.by);
    const body = store && bodyOf(store, header);
    const role = body && parseRoleBody(body);
    if (role?.kind !== "resident" || !role.ok || role.who !== header.by) return;
    if (this.state(operated.did).residents.has(role.who)) return;
    const word = await this.sign({ who: role.who, kind: "resident", ok: true }, `admit-${cid.toString().slice(-16)}`, [cid]);
    if (word !== "ok") this.ctx.logger("cities").warn("the admission of %s was not kept: %s", role.who, word);
  }

  /**
   * The people the operator listed (config `appoint`, zumind 0141): the city
   * admits the one whose join waits, then makes them coordinator (rule 2).
   * Once each: where the chain already holds the city's appointment of a
   * person, what came after stands, be it their giving the role up or the
   * coordinators' vote. True when a signature could not be checked just now.
   */
  private async appoint(): Promise<boolean> {
    const operated = this.operated;
    if (!operated) return false;
    const log = this.ctx.logger("cities");
    let busy = false;
    for (const who of this.config.appoint) {
      const { chain } = this.chain(operated.did);
      const appointed = (r: GovernanceRecord): boolean =>
        r.header.by === operated.did && r.body?.who === who && r.body.kind === "coordinator" && r.body.ok;
      if (chain.some(appointed)) continue;
      if (!this.state(operated.did).residents.has(who)) {
        // Their latest join, unless they have left since. Without one, they have not asked to join yet.
        let join: GovernanceRecord | undefined;
        for (const r of chain)
          if (r.header.by === who && r.body?.who === who && r.body.kind === "resident") join = r.body.ok ? r : undefined;
        if (!join) continue;
        const word = await this.sign({ who, kind: "resident", ok: true }, `admit-${join.cid.toString().slice(-16)}`, [join.cid]);
        if (word !== "ok") {
          log.warn("the admission of %s was not kept: %s", who, word);
          busy ||= word === "busy";
          continue;
        }
      }
      const word = await this.sign({ who, kind: "coordinator", ok: true }, `appoint-${who.replace(/[^A-Za-z0-9._:~-]/g, "-")}`);
      if (word === "ok") log.info("the city made %s coordinator", who);
      else log.warn("the appointment of %s was not kept: %s", who, word);
      busy ||= word === "busy";
    }
    return busy;
  }

  /** At the start the directory may be starting too, as in the dev profile: try for a few seconds. */
  private async appointAtStart(): Promise<void> {
    for (let attempt = 0; attempt < 50 && !this.closed; attempt++) {
      if (!(await this.appoint())) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** The host's decision on a record about to be kept (specs/city.md "The Chain"); undefined keeps it. */
  check(header: Header, cid: Cid, now: number): Stat | undefined {
    const city = this.operated?.did;
    // A closed city keeps what it holds and takes nothing new written to it (zumind 0184), but what the city signs
    // itself and a coordinator's word for its card, which may open it again (takeCard). Delivered again is held already.
    if (city !== undefined && header.to === city && header.by !== city && header.type !== CARD_ASK_TYPE && this.closedAt() !== undefined)
      return this.storage.find(cid) ? undefined : "deny";
    // A word for the city's card counts only from a coordinator in office.
    if (header.type === CARD_ASK_TYPE && header.to !== undefined && header.to === this.operated?.did) {
      if (this.storage.find(cid)) return undefined;
      return header.body !== null && hasRole(this.state(header.to), header.by, "coordinator") ? undefined : "deny";
    }
    if (header.type !== ROLE_TYPE || header.to === undefined) return undefined;
    // Delivered again: it is on the chain already.
    if (this.storage.find(cid)) return undefined;
    // "A city/role record is written once. It is not updated or removed."
    if (header.body === null || (this.storage.existing(header.by)?.atPath(header.type, header.key).length ?? 0) > 0) return "deny";
    const latest = this.chain(header.to).chain.at(-1);
    if (latest && !header.prev.some((p) => p.equals(latest.cid))) return "stale";
    if (Math.abs(Number(header.at) - now) > CHAIN_SKEW_MS) return "stale";
    return undefined;
  }

  /**
   * A city's governance as this host holds it now (Governance): brought in line with the catalog when the city's
   * city/role or city/invite records changed since, by taking the records new to it and the bodies that came for
   * records taken without one.
   */
  private governed(city: string): Governed {
    const catalog = this.storage.catalog;
    let kept = this.kept.get(city);
    if (!kept) {
      kept = { governance: new Governance(city), roles: undefined, invites: undefined, invitations: [], counted: 0, bodiless: new Map() };
      this.kept.set(city, kept);
    }
    const invites = catalog.version(city, INVITE_TYPE);
    if (kept.invites !== invites) {
      kept.invitations = this.readInvitations(city);
      kept.governance.invite(kept.invitations);
      kept.invites = invites;
    }
    const roles = catalog.version(city, ROLE_TYPE);
    if (kept.roles !== roles) {
      this.catchUp(city, kept);
      kept.roles = roles;
    }
    return kept.governance.now();
  }

  /**
   * Takes the city's governance records that `kept` lacks. The catalog counts them, and the newest ones are read
   * from it: a record the chain takes lists the chain's latest and comes after it (`check`), so what came since
   * is the newest. When the newest are not all new, every record is read again (`readAgain`).
   */
  private catchUp(city: string, kept: Kept): void {
    const catalog = this.storage.catalog;
    const filter = { to: city, type: ROLE_TYPE };
    const more = catalog.items(filter).length - kept.counted;
    if (more < 0) {
      this.readAgain(city, kept);
      return;
    }
    const records: GovernanceRecord[] = [];
    for (const [id, { by, cid, header }] of kept.bodiless) {
      const record = this.governing(by, cid, header, kept);
      if (!kept.bodiless.has(id)) records.push(record);
    }
    if (more > 0) {
      const rows = catalog.recent(filter, more);
      for (const row of rows) {
        const cid = Cid.fromBytes(row.cid);
        const header = decodeHeader(row.header);
        if (typeof header === "string" || header.at < 0 || kept.governance.has(cid.toString())) {
          this.readAgain(city, kept);
          return;
        }
        records.push(this.governing(row.by, cid, header, kept));
      }
      kept.counted += rows.length;
    }
    kept.governance.add(records);
  }

  /** Reads every governance record of the city again, from the stores of those who wrote them. */
  private readAgain(city: string, kept: Kept): void {
    const records: GovernanceRecord[] = [];
    kept.bodiless.clear();
    for (const store of this.storage.holders({ type: ROLE_TYPE, to: city })) {
      for (const { cid, header } of store.select({ type: ROLE_TYPE, to: city })) records.push(this.governing(store.did, cid, header, kept));
    }
    kept.counted = records.filter((r) => r.header.at >= 0).length;
    kept.governance.hold(records);
  }

  /** A governance record as the chain takes it, with its body if the host holds it; one whose body is not here yet is noted in `kept`. */
  private governing(by: string, cid: Cid, header: Header, kept: Kept): GovernanceRecord {
    const id = cid.toString();
    const bytes = header.body === null ? undefined : this.storage.existing(by)?.getBody(header.body);
    if (header.body !== null && bytes === undefined) {
      kept.bodiless.set(id, { by, cid, header });
      return { cid, header, body: undefined };
    }
    kept.bodiless.delete(id);
    const body = bytes && mapOf(decode(bytes));
    return { cid, header, body: body && parseRoleBody(body) };
  }

  /** The city's governance records in chain order, as this host holds them. */
  chain(city: string): {
    chain: readonly GovernanceRecord[];
    forks: readonly GovernanceRecord[];
  } {
    const { chain, forks } = this.governed(city);
    return { chain, forks };
  }

  /** The city's invitations current at their paths. */
  invitations(city: string): readonly Invitation[] {
    this.governed(city);
    return this.kept.get(city)?.invitations ?? [];
  }

  private readInvitations(city: string): Invitation[] {
    const found: Invitation[] = [];
    for (const store of this.storage.holders({ type: INVITE_TYPE, to: city })) {
      for (const { cid, header } of store.select({
        type: INVITE_TYPE,
        to: city,
      })) {
        const { refersTo } = resolvePath(store.atPath(header.type, header.key), this.storage.lookup);
        if (!refersTo?.cid.equals(cid)) continue;
        const body = bodyOf(store, header);
        const hash = body && parseInviteBody(body);
        if (hash) found.push({ cid, header, hash });
      }
    }
    return found;
  }

  /** Who is a resident of the city and who holds which role. */
  state(city: string): CityState {
    return this.governed(city).state;
  }

  /** Who held which role when (officeTerms), to judge a record by the offices of the time it was signed. */
  terms(city: string): readonly OfficeTerm[] {
    return this.governed(city).terms;
  }
}

/** One city's governance as this host last brought it in line with the catalog. */
interface Kept {
  readonly governance: Governance;
  /** The catalog's versions of the city's city/role and city/invite records it was brought in line at. */
  roles: number | undefined;
  invites: number | undefined;
  invitations: readonly Invitation[];
  /** How many of the records taken the catalog's `items` counts: those whose `at` is not before 1970. */
  counted: number;
  /** Records taken without their body, by CID: read again whenever the city's city/role records change. */
  readonly bodiless: Map<string, { readonly by: string; readonly cid: Cid; readonly header: Header }>;
}

function mapOf(value: Value): ValueMap | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as ValueMap)
    : undefined;
}

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  return bytes ? mapOf(decode(bytes)) : undefined;
}
