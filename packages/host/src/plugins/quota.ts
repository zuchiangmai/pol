import { QUOTA_GRANT_TYPE } from "@pol/contract/svc/quota";
import { fileLimits, type Meter, type MeterSpec, Quota, type QuotaGrant, QuotaLedger, quotaFiles } from "@pol/svc-kit";
import { Cid, decode, hasRole, heldAt, INVITE_TYPE, resolvePath, resolveSeatDid, type Value, type ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { Storage } from "../storage.ts";
import type {} from "./cities.ts";
import type {} from "./records.ts";

declare module "cordis" {
  interface Context {
    quota: QuotaService;
  }
}

function isMap(value: Value | undefined): value is ValueMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !Cid.isCid(value);
}

export function collectQuotaGrants(
  storage: Storage,
  city: string,
  maySign: (by: string, at: number) => boolean,
  resolveDid?: (did: string) => string,
): QuotaGrant[] {
  const out: QuotaGrant[] = [];
  for (const store of storage.holders({ type: QUOTA_GRANT_TYPE, to: city })) {
    const keys = new Set<string>();
    for (const { header } of store.select({ type: QUOTA_GRANT_TYPE, to: city })) keys.add(header.key);
    for (const key of keys) {
      const top = resolvePath(store.atPath(QUOTA_GRANT_TYPE, key), storage.lookup).current[0];
      if (!top || top.header.to !== city || top.header.body === null) continue;
      const at = Number(top.header.at);
      if (!Number.isSafeInteger(at) || !maySign(store.did, at)) continue;
      const bytes = store.getBody(top.header.body);
      if (!bytes) continue;
      let body: Value;
      try {
        body = decode(bytes);
      } catch {
        continue;
      }
      if (!isMap(body)) continue;
      const { to, service, meter, amount, until } = body;
      if (
        typeof to !== "string" ||
        !to.startsWith("did:") ||
        typeof service !== "string" ||
        typeof meter !== "string" ||
        typeof amount !== "number" ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        typeof until !== "number" ||
        !Number.isSafeInteger(until)
      )
        continue;
      out.push({
        id: top.cid.toString(),
        type: QUOTA_GRANT_TYPE,
        by: store.did,
        key,
        at,
        to: resolveDid ? resolveDid(to) : to,
        service,
        meter,
        amount,
        until,
      });
    }
  }
  return out;
}

export default class QuotaService extends Service {
  static readonly inject = ["records", "cities"];
  private opened: Quota | undefined;
  private grants: QuotaGrant[] | undefined;
  private readonly home: Context;

  constructor(ctx: Context) {
    super(ctx, "quota");
    this.home = ctx;
    ctx.on("records/kept", (header) => {
      if (
        header.type === QUOTA_GRANT_TYPE ||
        header.type === "city/role" ||
        header.type === INVITE_TYPE ||
        header.type.startsWith("seat/")
      ) {
        this.grants = undefined;
      }
    });
    ctx.on("records/check", (header) => {
      const city = ctx.cities.city();
      if (header.type !== QUOTA_GRANT_TYPE || header.body === null || city === undefined || header.to !== city) return undefined;
      return hasRole(ctx.cities.state(city), header.by, "coordinator") ? undefined : "deny";
    });
    ctx.effect(() => {
      const sweep = () => {
        try {
          this.opened?.ai?.recover();
        } catch {
          ctx.logger("quota").warn("The AI billing check could not complete.");
        }
      };
      const timer = setInterval(sweep, 15 * 60_000);
      timer.unref();
      return () => clearInterval(timer);
    }, "AI receipt review");
    ctx.effect(
      () => () => {
        this.opened?.ledger.close();
        this.opened = undefined;
      },
      "quota ledger",
    );
  }

  get city(): Quota {
    if (this.opened) return this.opened;
    const ctx = this.home;
    const city = ctx.cities.city();
    if (city === undefined) throw new Error("quota: this host operates no city (the cities row has no keyFile)");
    const storage = ctx.records.storage;
    const files = quotaFiles(storage.root, city);
    const log = ctx.logger("quota");
    const maySign = (by: string, at: number): boolean =>
      hasRole(ctx.cities.state(city), by, "coordinator") || heldAt(ctx.cities.terms(city), by, "coordinator", at);
    this.opened = new Quota({
      ledger: new QuotaLedger(files.ledger),
      ai: {
        city,
        roles: (did) => {
          const state = ctx.cities.state(city);
          const roles = state.roles.get(did) ?? [];
          return state.residents.has(did) ? [...roles, "resident"] : roles;
        },
        aliases: () => ctx.cities.state(city).seatDids,
      },
      limits: fileLimits(files.limits, (m) => log.warn(m)),
      grants: () => {
        this.grants ??= collectQuotaGrants(storage, city, maySign, (did) => resolveSeatDid(ctx.cities.state(city), did));
        return this.grants;
      },
      residents: () => ctx.cities.state(city).residents,
      oldBook: files.oldBook,
      now: storage.now,
    });
    this.opened.ai?.recover();
    return this.opened;
  }

  meter(spec: MeterSpec): Meter {
    const { meter, dispose } = this.city.register(spec);
    this.ctx.effect(() => dispose, `quota.meter(${meter.key})`);
    return meter;
  }
}
