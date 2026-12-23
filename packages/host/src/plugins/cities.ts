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
  isHeldBack,
  nextAt,
  normalizeHandle,
  type OfficeTerm,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  resolveSeatDid,
  rotationKey,
  SEAT_STEP_TYPES,
  type SeatStep,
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
  readonly keyFile: string | undefined;
  readonly create: boolean;
  readonly endpoint: string | undefined;
  readonly handle: string | undefined;
  readonly admit: string;
  readonly name: string;
  readonly appoint: readonly string[];
}

function handle(): Field<string> {
  const text = field.string();
  return (value) => {
    const v = text(value);
    if (!isHandle(v)) throw new ConfigIssue(`${JSON.stringify(v)} is not a handle such as "polis.exe.xyz"`);
    return normalizeHandle(v);
  };
}

const DIRECTORY_RETRY_MS = 200;
const DIRECTORY_RETRY_MAX_MS = 5 * 60_000;

export type DocumentOutcome = "same" | "updated" | "refused" | "closed";

export { CARD_ASK_TYPE, CARD_LIMITS, type CardBody, type CardChange, CITY_CARD_KEY, CITY_CARD_TYPE, cardChange } from "@pol/contract/city";

export interface CityCard {
  readonly did: string;
  readonly name: string;
  readonly tagline?: string;
  readonly about?: string;
  readonly site?: string;
  readonly directory?: string;
  readonly listed: boolean;
  readonly closed?: number;
}

function originOf(endpoint: string | undefined): string | undefined {
  if (endpoint === undefined) return undefined;
  try {
    const { origin } = new URL(endpoint);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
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
  private work: Promise<void> = Promise.resolve();
  private readonly kept = new Map<string, Kept>();
  private cardKept: { readonly stamp: number; readonly card: CardBody | undefined } | undefined;
  private closed = false;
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
    ctx.on("records/check", (header, cid) => this.check(header, cid, this.storage.now()));
    ctx.on("records/kept", (header, cid) => {
      const city = this.operated?.did;
      if (header.type === CARD_ASK_TYPE && header.to === city && header.by !== city) {
        setTimeout(() => void this.queue(() => this.takeCard(header)), 0);
        return;
      }
      if (header.type !== ROLE_TYPE || header.to !== city || header.by === city) return;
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
          const site = originOf(this.config.endpoint);
          const directory = this.ctx.get("did")?.directory?.trim();
          const answer: CityCard = {
            did: keys.did,
            name: card?.name ?? "",
            ...(card?.tagline !== undefined ? { tagline: card.tagline } : {}),
            ...(card?.about !== undefined ? { about: card.about } : {}),
            ...(site !== undefined ? { site } : {}),
            ...(directory !== undefined && directory !== "" ? { directory } : {}),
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
        const message = err instanceof Error ? err.message : String(err);
        this.ctx.logger("cities").warn("the city's DID document was not brought in line with the config: %s", message);
        return "refused" as const;
      });
  }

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
    this.storage.releaseHeldBack();
    const city = this.operated?.did;
    const store = city === undefined ? undefined : this.storage.existing(city);
    if (!store) return undefined;
    const stamp = this.storage.catalog.version(store.did, CITY_CARD_TYPE);
    if (this.cardKept?.stamp === stamp) return this.cardKept.card;
    const nowInt = Math.trunc(this.storage.now());
    const active = store.atPath(CITY_CARD_TYPE, CITY_CARD_KEY).filter((r) => !isHeldBack(r.header.at, nowInt));
    const { refersTo } = resolvePath(active, (id) => this.storage.activeLookup(id, nowInt));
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

  private async rename(): Promise<boolean> {
    const name = this.config.name;
    const card = this.card();
    const admit = this.config.admit === "open" ? "open" : "manual";
    if (!this.operated) return false;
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
    if (!listed) next.listed = false;
    const closed = change.closed === undefined ? card?.closed : change.closed ? (card?.closed ?? at) : undefined;
    if (closed !== undefined) next.closed = closed;
    next.asked = at;
    if (next.name === "") return void log.warn("a card from %s gives a city with no name no name", header.by);
    const word = await this.put(CITY_CARD_TYPE, CITY_CARD_KEY, next);
    if (word === "ok") log.info("the city's card was changed by %s", header.by);
    else log.warn("the city's card was not kept: %s", word);
    if (word === "ok" && change.admit === "open") await this.admitWaiting();
  }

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
    return (await this.putRecord(type, key, body)).stat;
  }

  async putRecord(type: string, key: string, body: ValueMap): Promise<{ readonly stat: Stat; readonly cid?: Cid }> {
    return this.writeRecord(type, key, body);
  }

  async remove(type: string, key: string): Promise<{ readonly stat: Stat; readonly cid?: Cid }> {
    return this.writeRecord(type, key, null);
  }

  private async writeRecord(type: string, key: string, body: ValueMap | null): Promise<{ readonly stat: Stat; readonly cid?: Cid }> {
    const operated = this.operated;
    const did = this.ctx.get("did");
    if (type === ROLE_TYPE || type === INVITE_TYPE) throw new CityError(`${type} records are signed through the chain`);
    if (!operated || !did || this.closed) return { stat: "busy" };
    this.storage.releaseHeldBack();
    const nowInt = Math.trunc(this.storage.now());
    const held = this.storage.existing(operated.did)?.atPath(type, key) ?? [];
    const active = held.filter((r) => !isHeldBack(r.header.at, nowInt));
    const { current } = resolvePath(active, (id) => this.storage.activeLookup(id, nowInt));
    const prev = sortPrev(current.map((r) => r.cid));
    const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
    const bodyRef = body === null ? null : bodyCid(body);
    const signed = await signRecord(
      {
        by: operated.did,
        to: operated.did,
        type,
        key,
        at: nextAt(
          nowInt,
          current.map((r) => r.header.at),
          Number.isFinite(last) ? last : undefined,
        ),
        ...(prev.length === 0 ? {} : { prev }),
        body: bodyRef,
      },
      operated.signer,
    );
    const cid = recordCid(signed);
    const stat = await deliver(
      {
        storage: this.storage,
        keys: did.resolver,
        live: this.ctx.records.live,
        check: (h, c) => this.check(h, c, this.storage.now()),
      },
      {
        recs: [signed],
        blocks: bodyRef !== null && body !== null ? { [bodyRef.toString()]: body } : {},
      },
    );
    const word = stat[cid.toString()] ?? "bad";
    return word === "ok" ? { stat: word, cid } : { stat: word };
  }

  /** Done when everything the city had to sign so far is signed or has failed. */
  settled(): Promise<void> {
    return this.work;
  }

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

  private async sign(body: ValueMap, key: string, acts: readonly Cid[] = []): Promise<Stat> {
    const operated = this.operated;
    const did = this.ctx.get("did");
    if (!operated || !did) return "busy";
    for (let attempt = 0; ; attempt++) {
      const latest = this.chain(operated.did).chain.at(-1)?.cid;
      const prev = latest ? [latest, ...acts.filter((c) => !c.equals(latest))] : [...acts];
      const at = nextAt(
        Math.trunc(this.storage.now()),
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
          live: this.ctx.records.live,
          check: (h, c) => this.check(h, c, this.storage.now()),
        },
        { recs: [signed], blocks: { [bodyCid(body).toString()]: body } },
      );
      const word = stat[recordCid(signed).toString()] ?? "bad";
      if (word !== "stale" || attempt >= 3) return word;
    }
  }

  private async admitWaiting(): Promise<void> {
    const operated = this.operated;
    if (!operated) return;
    const waiting = new Set([...this.state(operated.did).waiting.values()].map(String));
    for (const r of this.chain(operated.did).chain) if (waiting.has(r.cid.toString())) await this.admit(r.header, r.cid);
  }

  private async admit(header: Header, cid: Cid): Promise<void> {
    const operated = this.operated;
    if (!operated) return;
    const store = this.storage.existing(header.by);
    const body = store && bodyOf(store, header);
    const role = body && parseRoleBody(body);
    if (role?.kind !== "resident" || !role.ok || role.who !== header.by) return;
    const state = this.state(operated.did);
    if (!state.waiting.get(role.who)?.equals(cid) || state.left.get(role.who)?.voted) return;
    const word = await this.sign({ who: role.who, kind: "resident", ok: true }, `admit-${cid.toString().slice(-16)}`, [cid]);
    if (word !== "ok") this.ctx.logger("cities").warn("the admission of %s was not kept: %s", role.who, word);
  }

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

  private async appointAtStart(): Promise<void> {
    for (let attempt = 0; attempt < 50 && !this.closed; attempt++) {
      if (!(await this.appoint())) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** The host's decision on a record about to be kept (specs/city.md "The Chain"); undefined keeps it. */
  check(header: Header, cid: Cid, now = this.storage.now()): Stat | undefined {
    const city = this.operated?.did;
    if (city !== undefined && header.to === city && header.by !== city && header.type !== CARD_ASK_TYPE && this.closedAt() !== undefined)
      return this.storage.find(cid) ? undefined : "deny";
    if (header.type === CARD_ASK_TYPE && header.to !== undefined && header.to === this.operated?.did) {
      if (this.storage.find(cid)) return undefined;
      return header.body !== null && hasRole(this.state(header.to), header.by, "coordinator") ? undefined : "deny";
    }
    if (header.type !== ROLE_TYPE || header.to === undefined) return undefined;
    if (this.storage.find(cid)) return undefined;
    if (header.body === null || (this.storage.existing(header.by)?.atPath(header.type, header.key).length ?? 0) > 0) return "deny";
    const latest = this.chain(header.to).chain.at(-1);
    if (latest && !header.prev.some((p) => p.equals(latest.cid))) return "stale";
    if (Math.abs(Number(header.at) - now) > CHAIN_SKEW_MS) return "stale";
    return undefined;
  }

  private governed(city: string): Governed {
    this.storage.releaseHeldBack();
    const catalog = this.storage.catalog;
    let kept = this.kept.get(city);
    if (!kept) {
      kept = {
        governance: new Governance(city),
        roles: undefined,
        invites: undefined,
        invitations: [],
        seatsVersion: undefined,
        seatSteps: [],
        counted: 0,
        bodiless: new Map(),
      };
      this.kept.set(city, kept);
    }
    const invites = catalog.version(city, INVITE_TYPE);
    if (kept.invites !== invites) {
      kept.invitations = this.readInvitations(city);
      kept.governance.invite(kept.invitations);
      kept.invites = invites;
    }
    const seatsVersion = SEAT_STEP_TYPES.map((type) => catalog.version(city, type)).join(",");
    if (kept.seatsVersion !== seatsVersion) {
      kept.seatSteps = this.readSeatSteps(city);
      kept.governance.seats(kept.seatSteps);
      kept.seatsVersion = seatsVersion;
    }
    const roles = catalog.version(city, ROLE_TYPE);
    if (kept.roles !== roles) {
      this.catchUp(city, kept);
      kept.roles = roles;
    }
    return kept.governance.now();
  }

  private catchUp(city: string, kept: Kept): void {
    const nowInt = Math.trunc(this.storage.now());
    const catalog = this.storage.catalog;
    const filter = { to: city, type: ROLE_TYPE };
    const more = catalog.activeCount(filter, nowInt) - kept.counted;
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
      const rows = catalog.recent(filter, more, undefined, nowInt);
      for (const row of rows) {
        const cid = Cid.fromBytes(row.cid);
        const header = decodeHeader(row.header);
        if (typeof header === "string" || header.at < 0 || isHeldBack(header.at, nowInt) || kept.governance.has(cid.toString())) {
          this.readAgain(city, kept);
          return;
        }
        records.push(this.governing(row.by, cid, header, kept));
      }
      kept.counted += rows.length;
    }
    kept.governance.add(records);
  }

  private readAgain(city: string, kept: Kept): void {
    const nowInt = Math.trunc(this.storage.now());
    const records: GovernanceRecord[] = [];
    kept.bodiless.clear();
    for (const store of this.storage.holders({ type: ROLE_TYPE, to: city })) {
      for (const { cid, header } of store.select({ type: ROLE_TYPE, to: city })) {
        if (isHeldBack(header.at, nowInt)) continue;
        records.push(this.governing(store.did, cid, header, kept));
      }
    }
    kept.counted = records.filter((r) => r.header.at >= 0).length;
    kept.governance.hold(records);
  }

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
    const nowInt = Math.trunc(this.storage.now());
    const lookup = (id: string) => this.storage.activeLookup(id, nowInt);
    const found: Invitation[] = [];
    for (const store of this.storage.holders({ type: INVITE_TYPE, to: city })) {
      for (const { cid, header } of store.select({
        type: INVITE_TYPE,
        to: city,
      })) {
        if (isHeldBack(header.at, nowInt)) continue;
        const activeAtPath = store.atPath(header.type, header.key).filter((r) => !isHeldBack(r.header.at, nowInt));
        const { refersTo } = resolvePath(activeAtPath, lookup);
        if (!refersTo?.cid.equals(cid)) continue;
        const body = bodyOf(store, header);
        const inv = parseInvitation(cid, header, body);
        if (inv) found.push(inv);
      }
    }
    return found;
  }

  private readSeatSteps(city: string): SeatStep[] {
    const nowInt = Math.trunc(this.storage.now());
    const lookup = (id: string) => this.storage.activeLookup(id, nowInt);
    const found: SeatStep[] = [];
    for (const type of SEAT_STEP_TYPES) {
      for (const store of this.storage.holders({ type, to: city })) {
        for (const { cid, header } of store.select({ type, to: city })) {
          if (isHeldBack(header.at, nowInt)) continue;
          const activeAtPath = store.atPath(header.type, header.key).filter((r) => !isHeldBack(r.header.at, nowInt));
          const { refersTo } = resolvePath(activeAtPath, lookup);
          if (!refersTo?.cid.equals(cid)) continue;
          found.push({ cid, header, body: bodyOf(store, header) });
        }
      }
    }
    return found;
  }

  /** Who is a resident of the city and who holds which role. */
  state(city: string): CityState {
    return this.governed(city).state;
  }

  /** Maps a settled `did:seat:<cid>` stand-in to its bound person DID, leaving unsettled or real DIDs unchanged. */
  resolveDid(city: string, did: string): string {
    return resolveSeatDid(this.state(city), did);
  }

  /** Who held which role when (officeTerms), to judge a record by the offices of the time it was signed. */
  terms(city: string): readonly OfficeTerm[] {
    return this.governed(city).terms;
  }
}

interface Kept {
  readonly governance: Governance;
  roles: number | undefined;
  invites: number | undefined;
  invitations: readonly Invitation[];
  seatsVersion: string | undefined;
  seatSteps: readonly SeatStep[];
  counted: number;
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
