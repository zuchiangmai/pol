import { REQUIRED } from "@pol/boot";
import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type Context, FiberState, Service } from "cordis";
import { answerError, findEndpoint, listen, type Peer, preflight, WELL_KNOWN } from "../http.ts";
import { CORS, type Endpoint, problem } from "../respond.ts";

declare module "cordis" {
  interface Context {
    http: HttpService;
  }
}

export type ReadinessState = { readonly ready: true } | { readonly ready: false; readonly pending: readonly string[] };

const READY_PATH = "pol-ready";
const CORE_READY_ROWS: ReadonlySet<string> = new Set([...REQUIRED.host, "garden", "head"]);

/** One endpoint as a plugin mounts it: what it needs, it closes over. */
export interface Route {
  /** The name after /.well-known/; with a trailing "/" it is a prefix, such as "zu-blob/". */
  readonly path: string;
  readonly methods: readonly string[];
  /** `rest` is what follows a prefix path; empty otherwise. `peer` is who connected to the host: behind a proxy, the proxy. */
  handle(req: Request, rest: string, peer: Peer): Promise<Response>;
}

export interface HttpConfig {
  readonly port: number;
  readonly hostname: string;
  readonly origins: Volatile<readonly string[]>;
}

export function mountEndpoints<O extends object>(ctx: Context, list: readonly Endpoint<O>[], opts: O): void {
  for (const endpoint of list) {
    ctx.http.mount({ path: endpoint.path, methods: endpoint.methods, handle: (req, rest) => endpoint.handle(req, rest, opts) });
  }
}

export class HttpError extends Error {
  override name = "HttpError";
}

export default class HttpService extends Service {
  static readonly Config = fields<HttpConfig>({
    port: field.integer(0, 65535, 4100),
    hostname: field.string("127.0.0.1"),
    origins: field.volatile(field.strings([])),
  });

  port: number;
  private readonly config: LiveFields<HttpConfig>;
  private readonly routes = new Map<string, Route>();
  private readonly readyHolds = new Map<string, Set<symbol>>();

  constructor(ctx: Context, config: LiveFields<HttpConfig>) {
    super(ctx, "http");
    this.config = config;
    this.port = config.port;
  }

  get origins(): readonly string[] {
    return readLive(this.config.origins);
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const server = await listen((req, peer) => this.answer(req, peer), this.config.port, this.config.hostname);
    yield () => {
      server.closeAllConnections();
      server.close();
    };
    const address = server.address();
    if (typeof address === "object" && address !== null) this.port = address.port;
    this.ctx.logger("http").info("listening on http://%s:%d", this.config.hostname, this.port);
  }

  holdReady(name: string): () => void {
    const token = Symbol(name);
    return this.ctx.effect(() => {
      let set = this.readyHolds.get(name);
      if (!set) {
        set = new Set();
        this.readyHolds.set(name, set);
      }
      set.add(token);
      return () => {
        const current = this.readyHolds.get(name);
        if (!current) return;
        current.delete(token);
        if (current.size === 0) this.readyHolds.delete(name);
      };
    }, `http.holdReady(${name})`);
  }

  readiness(): ReadinessState {
    const pending = new Set<string>();
    const loader = this.ctx.get("loader");
    if (loader) {
      for (const entry of loader.entries()) {
        if (entry.options.group || entry.options.disabled) continue;
        const id = entry.options.id || entry.options.name;
        const outerState = entry.outerFiber?.state;
        const innerState = entry.innerFiber?.state;
        if (
          entry.inertia !== undefined ||
          outerState === FiberState.PENDING ||
          outerState === FiberState.LOADING ||
          innerState === FiberState.PENDING ||
          innerState === FiberState.LOADING
        ) {
          pending.add(id);
        } else if (CORE_READY_ROWS.has(id) && innerState !== FiberState.ACTIVE) {
          pending.add(id);
        }
      }
    } else if (this.ctx.fiber.state !== FiberState.ACTIVE) {
      pending.add("http");
    }
    for (const name of this.readyHolds.keys()) pending.add(name);
    if (pending.size === 0) return { ready: true };
    return { ready: false, pending: [...pending].sort() };
  }

  mount(route: Route): () => void {
    return this.ctx.effect(() => {
      if (route.path === READY_PATH) throw new HttpError(`${route.path} is reserved`);
      if (this.routes.has(route.path)) throw new HttpError(`${route.path} is already mounted`);
      this.routes.set(route.path, route);
      return () => this.routes.delete(route.path);
    }, `http.mount(${route.path})`);
  }

  paths(): string[] {
    return [...this.routes.keys()].sort();
  }

  async answer(req: Request, peer: Peer = { address: "127.0.0.1" }): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === `${WELL_KNOWN}${READY_PATH}`) {
      const early = preflight(req, ["GET", "HEAD"]);
      if (early) return early;
      const state = this.readiness();
      const body = `${JSON.stringify(state)}\n`;
      return new Response(req.method === "HEAD" ? null : body, {
        status: state.ready ? 200 : 503,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          ...CORS,
        },
      });
    }
    const hit = pathname.startsWith(WELL_KNOWN) ? findEndpoint(this.routes.values(), pathname.slice(WELL_KNOWN.length)) : undefined;
    if (!hit) return problem(404, "not found");
    const early = preflight(req, hit.endpoint.methods);
    if (early) return early;
    try {
      return await hit.endpoint.handle(req, hit.rest, peer);
    } catch (err) {
      return answerError(err);
    }
  }
}
