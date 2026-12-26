import { type CallContext, type Provider, SvcFailure, verifyStoredPass, type WatchHandler } from "@pol/svc-kit";
import {
  argsOf,
  COMMON_ERRORS,
  type Description,
  decode,
  descriptionCid,
  descriptionProblem,
  isCallName,
  isServiceName,
  isValueMap,
  NonceStore,
  type PassGrant,
  passAllowsCall,
  retOf,
  type Value,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { type AuthenticatedCaller, type AuthOptions, askingAuth } from "./auth.ts";
import { CORS, drisl, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";
import { serviceWatch } from "./service-watch.ts";
import type { Storage } from "./storage.ts";

export { type CallContext, type CallWard, type CallWards, type Handlers, type Provider, provider, SvcFailure, ward } from "@pol/svc-kit";

/** The services a host has loaded, for each city it runs. */
export class Services {
  private readonly cities = new Map<string, Map<string, Provider>>();

  /** Loads a provider for a city, one per service name. The function it returns unloads it again. */
  load(city: string, provider: Provider): () => void {
    const problem = descriptionProblem(provider.description);
    if (problem) throw new Error(`not a service description: ${problem}`);
    const name = provider.description.name;
    let m = this.cities.get(city);
    if (!m) {
      m = new Map();
      this.cities.set(city, m);
    }
    if (m.has(name)) throw new Error(`service ${name} is already loaded for ${city}`);
    m.set(name, provider);
    return () => {
      if (m.get(name) === provider) m.delete(name);
    };
  }

  /** The city a request is for: `to`, or the only city when there is one. */
  city(to: string | null): string | undefined {
    if (to !== null) return this.cities.has(to) ? to : undefined;
    return this.cities.size === 1 ? [...this.cities.keys()][0] : undefined;
  }

  get(city: string, name: string): Provider | undefined {
    return this.cities.get(city)?.get(name);
  }

  of(city: string): Provider[] {
    return [...(this.cities.get(city)?.values() ?? [])];
  }

  get size(): number {
    return this.cities.size;
  }
}

function guardOf({ wards }: Provider, call: string) {
  return wards && Object.hasOwn(wards, call) ? wards[call] : undefined;
}

function watchHandlerOf(provider: Provider, call: string): WatchHandler | undefined {
  if (provider.watches) {
    if (!Object.hasOwn(provider.watches, call)) return undefined;
    const handler = provider.watches[call];
    return typeof handler === "function" ? handler : undefined;
  }
  return undefined;
}

function authOf(opts: Pick<HandlerOptions, "keys" | "nonces" | "origins" | "dev">): AuthOptions {
  return {
    isCurrentKey: (by, pub) => opts.keys.isCurrentKey(by, pub),
    nonces: opts.nonces ?? new NonceStore(),
    ...(opts.origins ? { origins: opts.origins } : {}),
    ...(opts.dev ? { dev: true } : {}),
  };
}

export const SVC_MISSING_HEADER = "x-zu-svc-missing";

function failure(word: string, status: number, text?: string): Response {
  const res = drisl(text === undefined ? { err: word } : { err: word, text }, status);
  return res;
}

function missingEndpointFailure(): Response {
  const res = failure("none", COMMON_ERRORS.none);
  res.headers.set(SVC_MISSING_HEADER, "1");
  return res;
}

export type ResolvedPass = { readonly ok: true; readonly giver: string; readonly grant: PassGrant } | { readonly ok: false };

export function resolveSvcPass(
  storage: Storage | undefined,
  city: string,
  caller: AuthenticatedCaller,
  nowMs: number = storage?.now() ?? Date.now(),
): ResolvedPass {
  const checked = verifyStoredPass(storage, city, caller.did, caller.cap, nowMs);
  return checked.ok ? { ok: true, giver: checked.giver, grant: checked.grant } : { ok: false };
}

function allowsPassCall(grant: PassGrant, service: string, call: string): boolean {
  return passAllowsCall(grant, service, call) || (service === "demos" && passAllowsCall(grant, "agent", call));
}

export const svcList: Endpoint<
  Pick<HandlerOptions, "keys" | "dev" | "nonces" | "origins" | "services"> & { storage?: Storage | undefined }
> = {
  path: "zu-svc",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const services = opts.services;
    if (!services || services.size === 0) return drisl({ svcs: {} });
    const to = new URL(req.url).searchParams.get("to");
    const city = services.city(to);
    if (city === undefined) return problem(400, to === null ? "give to: this host runs several cities" : "this host runs no such city");
    const caller = await askingAuth(req, authOf(opts), { allowPass: true });
    if (caller?.cap !== undefined) {
      const nowMs = opts.storage?.now() ?? Date.now();
      const resolved = resolveSvcPass(opts.storage, city, caller, nowMs);
      if (!resolved.ok) return failure("deny", COMMON_ERRORS.deny);
      const svcs: ValueMap = {};
      const blocks: ValueMap = {};
      for (const p of services.of(city)) {
        if (p.allows && !p.allows(resolved.giver)) continue;
        const calls: Description["calls"] = {};
        let count = 0;
        for (const [callName, callDesc] of Object.entries(p.description.calls)) {
          if (!allowsPassCall(resolved.grant, p.description.name, callName)) continue;
          const guard = guardOf(p, callName);
          if (guard && !guard.allows(resolved.giver)) continue;
          calls[callName] = callDesc;
          count++;
        }
        if (count === 0) continue;
        const narrowed: Description = { ...p.description, calls };
        const cid = descriptionCid(narrowed);
        svcs[p.description.name] = { spec: cid };
        blocks[cid.toString()] = narrowed;
      }
      return drisl({ svcs, blocks });
    }
    const asker = caller?.did;
    const svcs: ValueMap = {};
    const blocks: ValueMap = {};
    for (const p of services.of(city)) {
      if (p.allows && !p.allows(asker)) continue;
      const cid = descriptionCid(p.description);
      svcs[p.description.name] = { spec: cid };
      blocks[cid.toString()] = p.description;
    }
    return drisl({ svcs, blocks });
  },
};

export const svcCall: Endpoint<
  Pick<HandlerOptions, "keys" | "dev" | "nonces" | "origins" | "services" | "maxRequestBytes"> & {
    storage?: Storage | undefined;
  }
> = {
  path: "zu-svc/",
  methods: ["POST"],
  async handle(req, rest, opts) {
    const [service, call, extra] = rest.split("/");
    const services = opts.services;
    if (extra !== undefined || !service || !call || !isServiceName(service) || !isCallName(call) || !services) {
      return missingEndpointFailure();
    }
    const to = new URL(req.url).searchParams.get("to");
    const city = services.city(to);
    if (city === undefined)
      return failure("bad", COMMON_ERRORS.bad, to === null ? "give to: this host runs several cities" : "no such city here");
    const provider = services.get(city, service);
    const d = provider?.description;
    if (!provider || !d || !Object.hasOwn(d.calls, call)) return missingEndpointFailure();

    const caller = await askingAuth(req, authOf(opts), { allowPass: true });
    let effectiveAsker: string | undefined;
    let passCtx: { readonly holder: string; readonly cap: string } | undefined;
    if (caller?.cap !== undefined) {
      const nowMs = opts.storage?.now() ?? Date.now();
      const resolved = resolveSvcPass(opts.storage, city, caller, nowMs);
      if (!resolved.ok || !allowsPassCall(resolved.grant, service, call)) {
        return failure("deny", COMMON_ERRORS.deny);
      }
      effectiveAsker = resolved.giver;
      passCtx = { holder: caller.did, cap: caller.cap.toString() };
    } else {
      effectiveAsker = caller?.did;
    }
    if (provider.allows && !provider.allows(effectiveAsker)) {
      if (effectiveAsker === undefined)
        return new Response("this call needs an authentication statement\n", {
          status: 401,
          headers: { "www-authenticate": "Zu", ...CORS },
        });
      return failure("deny", COMMON_ERRORS.deny);
    }
    const callWard = guardOf(provider, call);
    if (callWard && !callWard.allows(effectiveAsker)) {
      return failure("deny", COMMON_ERRORS.deny, callWard.reason);
    }

    const defaultMaxRequestBytes = service === "demos" || service === "agent" || service === "stt" ? 48 * 1024 * 1024 : 8 * 1024 * 1024;
    let input: Value;
    try {
      input = decode(await readLimited(req, opts.maxRequestBytes ?? defaultMaxRequestBytes));
    } catch (err) {
      if ((err as Error).name === "TooLarge") return failure("big", COMMON_ERRORS.big);
      return failure("bad", COMMON_ERRORS.bad, "the input is not DRISL");
    }
    if (!isValueMap(input)) return failure("bad", COMMON_ERRORS.bad, "the input is not a map");
    const bad = valueProblem(argsOf(d, call), input);
    if (bad) return failure("bad", COMMON_ERRORS.bad, bad);

    let output: ValueMap;
    try {
      const callCtx: CallContext =
        effectiveAsker === undefined
          ? { to: city }
          : passCtx
            ? { asker: effectiveAsker, holder: passCtx.holder, cap: passCtx.cap, to: city }
            : { asker: effectiveAsker, to: city };
      const watch = req.headers.get("accept") === "text/event-stream" ? watchHandlerOf(provider, call) : undefined;
      if (watch) {
        if (!caller)
          return new Response("this call needs an authentication statement\n", {
            status: 401,
            headers: { "www-authenticate": "Zu", ...CORS },
          });
        const args = input;
        return serviceWatch(
          req,
          retOf(d, call),
          (signal) => watch(args, callCtx, signal),
          async () => {
            if (services.get(city, service) !== provider) return false;
            if (provider.allows && !provider.allows(effectiveAsker)) return false;
            if (callWard && !callWard.allows(effectiveAsker)) return false;
            if (!caller.cap) return opts.keys.isCurrentKey(caller.did, caller.pub);
            const pass = resolveSvcPass(opts.storage, city, caller);
            return pass.ok && pass.giver === effectiveAsker && passAllowsCall(pass.grant, service, call);
          },
        );
      }
      output = await provider.call(call, input, callCtx);
    } catch (err) {
      if (!(err instanceof SvcFailure)) throw err;
      const common = COMMON_ERRORS[err.word as keyof typeof COMMON_ERRORS];
      return failure(err.word, common ?? 400, err.message === err.word ? undefined : err.message);
    }
    const wrong = valueProblem(retOf(d, call), output, "output");
    if (wrong) throw new Error(`service ${service} gave an output its description does not allow: ${wrong}`);
    return drisl(output);
  },
};
