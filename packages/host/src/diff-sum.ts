import { base64urlDecode, Cid, decode, isDid, isType, type NegentropyView, NonceStore, type ValueMap } from "@pol/zu";
import { type AuthenticatedCaller, askingAuth, Forbidden, isPrivateType, Unauthorized } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { diffSet } from "./diff.ts";
import type { Filter } from "./person.ts";
import { drisl, type Endpoint, type HandlerOptions } from "./respond.ts";

export const DIFF_SUM_LIMIT = 128;

const CLASS_STAR = /^[a-z][a-z0-9-]{0,31}\/\*$/;
const ALLOWED_SPEC_KEYS = new Set(["by", "to", "type", "since", "until", "mode"]);
const MAX_INT64 = 2n ** 63n - 1n;

function isSpecMap(v: unknown): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

function own(map: ValueMap, key: string): unknown {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

function nonNegInt64(name: string, v: unknown): bigint {
  let n: bigint;
  if (typeof v === "bigint") {
    n = v;
  } else if (typeof v === "number" && Number.isSafeInteger(v)) {
    n = BigInt(v);
  } else {
    throw new BadRequest(`${name} is not an integer`);
  }
  if (n < 0n) throw new BadRequest(`${name} must be non-negative`);
  if (n > MAX_INT64) throw new BadRequest(`${name} is outside signed 64 bits`);
  return n;
}

export function parseDiffSumSpec(spec: unknown): Filter {
  if (!isSpecMap(spec)) throw new BadRequest("each item in q must be a filter map");
  for (const key of Object.keys(spec)) {
    if (!ALLOWED_SPEC_KEYS.has(key)) throw new BadRequest(`${key} does not name a set to compare`);
  }
  const rawBy = own(spec, "by");
  const rawTo = own(spec, "to");
  const rawType = own(spec, "type");
  const rawSince = own(spec, "since");
  const rawUntil = own(spec, "until");
  const rawMode = own(spec, "mode");

  let by: string | undefined;
  if (rawBy !== undefined) {
    if (typeof rawBy !== "string" || !isDid(rawBy)) throw new BadRequest("by is not a DID");
    by = rawBy;
  }
  let to: string | undefined;
  if (rawTo !== undefined) {
    if (typeof rawTo !== "string" || !isDid(rawTo)) throw new BadRequest("to is not a DID");
    to = rawTo;
  }
  let type: string | undefined;
  if (rawType !== undefined) {
    if (typeof rawType !== "string" || (!isType(rawType) && !CLASS_STAR.test(rawType))) {
      throw new BadRequest("type is neither a type nor a class with a star");
    }
    type = rawType;
  }
  if (rawMode !== undefined && rawMode !== "frontier" && rawMode !== "all") {
    throw new BadRequest("mode must be frontier or all");
  }
  const since = rawSince === undefined ? undefined : nonNegInt64("since", rawSince);
  const until = rawUntil === undefined ? undefined : nonNegInt64("until", rawUntil);
  if (by === undefined && type === undefined) throw new BadRequest("give by or type");
  if (since !== undefined && until !== undefined && since >= until) throw new BadRequest("since must be below until");

  return {
    ...(by !== undefined ? { by } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(rawMode === "frontier" ? { frontier: true } : {}),
  };
}

export function parseDiffSumQuery(params: URLSearchParams): Filter[] {
  for (const name of params.keys()) {
    if (name !== "q") throw new BadRequest(`pol-diff-sum takes q, not ${name}`);
    if (params.getAll(name).length > 1) throw new BadRequest("q given more than once");
  }
  const encoded = params.get("q");
  if (encoded === null || encoded === "") throw new BadRequest("give q");
  let bytes: Uint8Array;
  try {
    bytes = base64urlDecode(encoded);
  } catch {
    throw new BadRequest("q is not valid base64url");
  }
  const decoded = decode(bytes);
  if (!Array.isArray(decoded) || decoded.length < 1 || decoded.length > DIFF_SUM_LIMIT) {
    throw new BadRequest(`q must be an array of 1 to ${DIFF_SUM_LIMIT} filters`);
  }
  return decoded.map(parseDiffSumSpec);
}

function gateFilterWithCaller(rawFilter: Filter, caller: AuthenticatedCaller | undefined, hasKeys: boolean): Filter {
  const explicitPrivate = isPrivateType(rawFilter.type);
  if (!hasKeys) {
    if (explicitPrivate) throw new Unauthorized("this request needs an authentication statement");
    return rawFilter;
  }
  if (explicitPrivate) {
    if (caller === undefined) throw new Unauthorized("this request needs an authentication statement");
    if (rawFilter.by !== caller.did) throw new Forbidden("private records belong to their writer");
    return { ...rawFilter, includePrivate: true };
  }
  if (caller !== undefined && rawFilter.by !== undefined && rawFilter.by === caller.did) {
    return { ...rawFilter, includePrivate: true };
  }
  return rawFilter;
}

export const diffSum: Endpoint<Pick<HandlerOptions, "storage" | "diffSets" | "keys" | "nonces" | "origins" | "dev">> = {
  path: "pol-diff-sum",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const rawFilters = parseDiffSumQuery(new URL(req.url).searchParams);
    const keys = opts.keys;
    let caller: AuthenticatedCaller | undefined;
    if (keys) {
      opts.nonces ??= new NonceStore();
      caller = await askingAuth(req, {
        isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub),
        nonces: opts.nonces,
        ...(opts.origins ? { origins: opts.origins } : {}),
        ...(opts.dev ? { dev: true } : {}),
      });
      if (caller?.cap !== undefined) throw new Unauthorized("passes are only valid for service calls");
    }
    const sums: Uint8Array[] = [];
    for (const rawFilter of rawFilters) {
      const filter = gateFilterWithCaller(rawFilter, caller, keys !== undefined);
      const view: NegentropyView = opts.diffSets?.view(filter) ?? diffSet(opts.storage, filter);
      sums.push(view.fingerprint(0, view.size));
    }
    const res = drisl({ sums });
    res.headers.set("cache-control", "no-store");
    return res;
  },
};
