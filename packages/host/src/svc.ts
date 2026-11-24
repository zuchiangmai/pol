// GET /.well-known/zu-svc and POST /.well-known/zu-svc/<service>/<call>
// (specs/svc.md). The host lists the services it has loaded for a city and
// makes their calls. Who does the work is a Provider, in this process or a
// proxy to one elsewhere; how a city records which services it loads is not
// specified yet, so the host's own code loads them.

import {
  type Args,
  argsOf,
  type CallName,
  COMMON_ERRORS,
  type Description,
  decode,
  descriptionCid,
  descriptionProblem,
  isCallName,
  isServiceName,
  NonceStore,
  type Ret,
  retOf,
  type TypedDescription,
  type Value,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { type AuthOptions, askingDid } from "./auth.ts";
import { CORS, drisl, type Endpoint, type HandlerOptions, problem, readLimited } from "./respond.ts";

/** A failure with a word: one of svc.md's common words, or one of the call's own `errs`. */
export class SvcFailure extends Error {
  override name = "SvcFailure";
  readonly word: string;
  constructor(word: string, text?: string) {
    super(text ?? word);
    this.word = word;
  }
}

export interface CallContext {
  /** The DID that asks, from its authentication statement; undefined without one. */
  asker?: string;
  /** The city the call is made for. */
  to: string;
}

export interface Provider {
  description: Description;
  /** Whether this asker may call the service. Default: anyone. Without a statement, `asker` is undefined. */
  allows?(asker: string | undefined): boolean;
  call(call: string, input: ValueMap, ctx: CallContext): Promise<ValueMap>;
}

/**
 * One function for each call of a description, typed by it. The type checker refuses a missing call, a call the
 * description does not have, and an output it does not allow. The input reaching a function has been checked
 * against the call's `args` already (svcCall); its output is checked against `ret` after.
 */
export type Handlers<S extends TypedDescription> = {
  readonly [C in CallName<S>]: (input: Args<S, C>, ctx: CallContext) => Promise<Ret<S, C>>;
};

type CallHandler = (input: ValueMap, ctx: CallContext) => Promise<ValueMap>;

function isCallHandler(value: unknown): value is CallHandler {
  return typeof value === "function";
}

/** A provider made of one function for each call. */
export function provider<S extends TypedDescription>(
  description: S,
  handlers: Handlers<S>,
  allows?: (asker: string | undefined) => boolean,
): Provider {
  const table = new Map<string, CallHandler>();
  for (const [call, fn] of Object.entries(handlers)) {
    if (isCallHandler(fn)) table.set(call, fn);
  }
  for (const call of Object.keys(description.calls)) {
    if (!table.has(call)) throw new Error(`service ${description.name}: no function for the call ${call}`);
  }
  return {
    description,
    ...(allows ? { allows } : {}),
    call(call, input, ctx) {
      const fn = table.get(call);
      if (!fn) return Promise.reject(new SvcFailure("none"));
      return fn(input, ctx);
    },
  };
}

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
    // The city stays known after its last service is unloaded, so that `to` still names it.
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

function authOf(opts: Pick<HandlerOptions, "keys" | "nonces" | "origins" | "dev">): AuthOptions {
  return {
    isCurrentKey: (by, pub) => opts.keys.isCurrentKey(by, pub),
    nonces: opts.nonces ?? new NonceStore(),
    ...(opts.origins ? { origins: opts.origins } : {}),
    ...(opts.dev ? { dev: true } : {}),
  };
}

function failure(word: string, status: number, text?: string): Response {
  const res = drisl(text === undefined ? { err: word } : { err: word, text }, status);
  return res;
}

export const svcList: Endpoint<Pick<HandlerOptions, "keys" | "dev" | "nonces" | "origins" | "services">> = {
  path: "zu-svc",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const services = opts.services;
    if (!services || services.size === 0) return drisl({ svcs: {} });
    const to = new URL(req.url).searchParams.get("to");
    const city = services.city(to);
    // "A host that runs several cities ... answers a request without `to` with status 400."
    if (city === undefined) return problem(400, to === null ? "give to: this host runs several cities" : "this host runs no such city");
    const asker = await askingDid(req, authOf(opts));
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

export const svcCall: Endpoint<Pick<HandlerOptions, "keys" | "dev" | "nonces" | "origins" | "services" | "maxRequestBytes">> = {
  path: "zu-svc/",
  methods: ["POST"],
  async handle(req, rest, opts) {
    const [service, call, extra] = rest.split("/");
    const services = opts.services;
    if (extra !== undefined || !service || !call || !isServiceName(service) || !isCallName(call) || !services) {
      return failure("none", COMMON_ERRORS.none);
    }
    const to = new URL(req.url).searchParams.get("to");
    const city = services.city(to);
    if (city === undefined)
      return failure("bad", COMMON_ERRORS.bad, to === null ? "give to: this host runs several cities" : "no such city here");
    const provider = services.get(city, service);
    const d = provider?.description;
    if (!provider || !d || !(call in d.calls)) return failure("none", COMMON_ERRORS.none);

    const asker = await askingDid(req, authOf(opts));
    if (provider.allows && !provider.allows(asker)) {
      // without a statement the host cannot tell whether it would make the call: 401, as svc.md says
      if (asker === undefined)
        return new Response("this call needs an authentication statement\n", {
          status: 401,
          headers: { "www-authenticate": "Zu", ...CORS },
        });
      return failure("deny", COMMON_ERRORS.deny);
    }

    let input: Value;
    try {
      input = decode(await readLimited(req, opts.maxRequestBytes ?? 8 * 1024 * 1024));
    } catch (err) {
      if ((err as Error).name === "TooLarge") return failure("big", COMMON_ERRORS.big);
      return failure("bad", COMMON_ERRORS.bad, "the input is not DRISL");
    }
    const bad = valueProblem(argsOf(d, call), input);
    if (bad) return failure("bad", COMMON_ERRORS.bad, bad);

    let output: ValueMap;
    try {
      output = await provider.call(call, input as ValueMap, asker === undefined ? { to: city } : { asker, to: city });
    } catch (err) {
      if (!(err instanceof SvcFailure)) throw err;
      const common = COMMON_ERRORS[err.word as keyof typeof COMMON_ERRORS];
      // a word from the call's own errs has status 400
      return failure(err.word, common ?? 400, err.message === err.word ? undefined : err.message);
    }
    const wrong = valueProblem(retOf(d, call), output, "output");
    if (wrong) throw new Error(`service ${service} gave an output its description does not allow: ${wrong}`);
    return drisl(output);
  },
};
