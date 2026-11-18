// host-cities (ARCHITECTURE.md "内核"; specs/city.md): a city's governance
// chain and the state worked out from it, `ctx.cities`. The chain checks run
// on the `records/check` capability event, in the same step as keeping the
// record, so two records can never both follow the city's latest one.
//
// With a key file, the host is also the operator of one city (specs/city.md:
// "the host that runs it" holds the city's keys). In development and the
// preview it can make the city's DID, with the `pol` city entry. Under the
// "open" policy the city admits every join at once (rule 2); "manual" leaves
// admission to coordinators. pol-city (pol's own endpoint, zumind 0110) says
// which city this host runs, so a page on any hostname finds it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import {
  bodyCid,
  CHAIN_SKEW_MS,
  type Cid,
  type CityState,
  cityState,
  createGenesis,
  decode,
  fromHex,
  type GovernanceRecord,
  type Header,
  INVITE_TYPE,
  type Invitation,
  orderChain,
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
  submitOperation,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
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
  /** "open": the city admits every join at once; "manual": coordinators admit. */
  readonly admit: string;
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
    admit: field.string("manual"),
  });

  private readonly storage: Storage;
  private readonly config: CitiesConfig;
  private operated: { did: string; signer: Signer } | undefined;

  constructor(
    ctx: Context,
    config: CitiesConfig = {
      keyFile: undefined,
      create: false,
      endpoint: undefined,
      admit: "manual",
    },
  ) {
    super(ctx, "cities");
    if (config.admit !== "open" && config.admit !== "manual") throw new CityError(`admit is open or manual, not ${config.admit}`);
    this.storage = ctx.records.storage;
    this.config = config;
    ctx.on("records/check", (header, cid) => this.check(header, cid, Date.now()));
    ctx.on("records/kept", (header, cid) => {
      if (this.config.admit === "open") setTimeout(() => void this.admit(header, cid), 0);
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
      const did = keys.did;
      yield http.mount({
        path: "pol-city",
        methods: ["GET"],
        handle: async () =>
          new Response(did, {
            status: 200,
            headers: { "content-type": "text/plain", ...CORS },
          }),
      });
    }
    this.ctx.logger("cities").info("operating %s (admission: %s)", keys.did, this.config.admit);
  }

  /** The city this host operates, if any. */
  city(): string | undefined {
    return this.operated?.did;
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

  /** Under the open policy: the city admits a join it has just kept (rule 2), after the chain's latest record. */
  private async admit(header: Header, cid: Cid): Promise<void> {
    const operated = this.operated;
    if (!operated || header.type !== ROLE_TYPE || header.to !== operated.did || header.by === operated.did) return;
    const store = this.storage.existing(header.by);
    const body = store && bodyOf(store, header);
    const role = body && parseRoleBody(body);
    if (role?.kind !== "resident" || !role.ok || role.who !== header.by) return;
    if (this.state(operated.did).residents.has(role.who)) return;
    const latest = this.chain(operated.did).chain.at(-1);
    const admission = { who: role.who, kind: "resident", ok: true };
    const prev = latest && !latest.cid.equals(cid) ? [latest.cid, cid] : [cid];
    const signed = await signRecord(
      {
        by: operated.did,
        to: operated.did,
        type: ROLE_TYPE,
        key: `admit-${recordCid(header).toString().slice(-16)}`,
        at: Date.now(),
        prev,
        body: bodyCid(admission),
      },
      operated.signer,
    );
    const did = this.ctx.get("did");
    if (!did) return;
    const stat = await deliver(
      {
        storage: this.storage,
        keys: did.resolver,
        check: (h, c) => this.check(h, c, Date.now()),
      },
      {
        recs: [signed],
        blocks: { [bodyCid(admission).toString()]: admission },
      },
    );
    const word = stat[recordCid(signed).toString()];
    if (word !== "ok") this.ctx.logger("cities").warn("the admission of %s was not kept: %s", role.who, word);
  }

  /** The host's decision on a record about to be kept (specs/city.md "The Chain"); undefined keeps it. */
  check(header: Header, cid: Cid, now: number): Stat | undefined {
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

  /** The city's governance records in chain order, as this host holds them. */
  chain(city: string): {
    chain: GovernanceRecord[];
    forks: GovernanceRecord[];
  } {
    const records: GovernanceRecord[] = [];
    for (const store of this.storage.stores()) {
      for (const { cid, header } of store.select({
        type: ROLE_TYPE,
        to: city,
      })) {
        const body = bodyOf(store, header);
        records.push({ cid, header, body: body && parseRoleBody(body) });
      }
    }
    return orderChain(records);
  }

  /** The city's invitations current at their paths. */
  invitations(city: string): Invitation[] {
    const found: Invitation[] = [];
    for (const store of this.storage.stores()) {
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
    return cityState(city, this.chain(city).chain, this.invitations(city));
  }
}

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as ValueMap)
    : undefined;
}
