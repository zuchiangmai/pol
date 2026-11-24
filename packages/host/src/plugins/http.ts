// host-http (ARCHITECTURE.md "Kernel and default plugins"): the host's one HTTP server, `ctx.http`.
// Plugins mount their endpoints under /.well-known/; a mount is an effect of
// the mounting plugin, so unloading the plugin takes its endpoints away.

import { field, fields } from "@pol/boot/config";
import { type Context, Service } from "cordis";
import { answerError, findEndpoint, listen, type Peer, preflight, WELL_KNOWN } from "../http.ts";
import { type Endpoint, problem } from "../respond.ts";

declare module "cordis" {
  interface Context {
    http: HttpService;
  }
}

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
  /** Other origins this host answers under, for the `aud` of statements; behind a proxy, the public one. */
  readonly origins: readonly string[];
}

/** Mounts Zu endpoints with the options they read, for as long as `ctx`'s plugin stays loaded. */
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
    origins: field.strings([]),
  });

  readonly origins: readonly string[];
  /** The port the server listens on; differs from the config when that asks for port 0. */
  port: number;
  private readonly config: HttpConfig;
  private readonly routes = new Map<string, Route>();

  constructor(ctx: Context, config: HttpConfig) {
    super(ctx, "http");
    this.config = config;
    this.origins = config.origins;
    this.port = config.port;
  }

  async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
    const server = await listen((req, peer) => this.answer(req, peer), this.config.port, this.config.hostname);
    yield () => {
      // zu-live answers never end by themselves.
      server.closeAllConnections();
      server.close();
    };
    const address = server.address();
    if (typeof address === "object" && address !== null) this.port = address.port;
    this.ctx.logger("http").info("listening on http://%s:%d", this.config.hostname, this.port);
  }

  /** Mounts an endpoint for as long as the calling plugin stays loaded. One plugin per path. */
  mount(route: Route): () => void {
    // `this.ctx` is the caller's context, so the effect belongs to the caller's fiber.
    return this.ctx.effect(() => {
      if (this.routes.has(route.path)) throw new HttpError(`${route.path} is already mounted`);
      this.routes.set(route.path, route);
      return () => this.routes.delete(route.path);
    }, `http.mount(${route.path})`);
  }

  /** The paths mounted now. */
  paths(): string[] {
    return [...this.routes.keys()].sort();
  }

  private async answer(req: Request, peer: Peer): Promise<Response> {
    const { pathname } = new URL(req.url);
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
