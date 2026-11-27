// host-auth (ARCHITECTURE.md "Kernel and default plugins"): checking the statements requests carry,
// and the login relay, `ctx.auth`. Mounts zu-relay/ and zu-login; in
// development also dev-handle. One nonce store for the whole host, so a
// statement cannot be used twice across endpoints.

import { field, fields } from "@pol/boot/config";
import { NonceStore } from "@pol/zu";
import { type Context, Service } from "cordis";
import { requireDid } from "../auth.ts";
import type { HandleTable } from "../handles.ts";
import { answerRelay, RELAY_LIMITS, Relay, relay, zuLogin } from "../relay.ts";
import { type Endpoint, type HandlerOptions, problem } from "../respond.ts";
import type DidService from "./did.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    auth: AuthService;
  }
}

export interface AuthConfig {
  /** The https URL of the login page this host names at zu-login. */
  readonly loginPage: string | undefined;
  /** Most login relay rooms held at once. */
  readonly relayRooms: number;
  /** Most bytes of sealed messages the relay holds at once. */
  readonly relayBytes: number;
  /** Most unread messages one client (an address; an IPv6 /64) may have waiting in the relay. */
  readonly relayPerClient: number;
}

/** What an endpoint needs to check a statement. */
export type StatementOptions = Pick<HandlerOptions, "keys" | "nonces" | "origins" | "dev">;

export default class AuthService extends Service {
  static readonly inject = ["http", "did"];
  static readonly Config = fields<AuthConfig>({
    loginPage: field.optional(field.string()),
    relayRooms: field.integer(1, 1_000_000, RELAY_LIMITS.maxRooms),
    relayBytes: field.integer(64 * 1024, 4 * 1024 * 1024 * 1024, RELAY_LIMITS.maxBytes),
    relayPerClient: field.integer(1, 1_000_000, RELAY_LIMITS.perClient),
  });

  readonly nonces = new NonceStore();
  readonly statements: StatementOptions;

  constructor(ctx: Context, config: AuthConfig) {
    super(ctx, "auth");
    const did = ctx.did;
    this.statements = { keys: did.resolver, nonces: this.nonces, origins: ctx.http.origins, dev: did.dev };
    const rooms = new Relay({ maxRooms: config.relayRooms, maxBytes: config.relayBytes, perClient: config.relayPerClient });
    // Mounted by itself, not as an endpoint, so that it knows who connected: its limits are per client.
    ctx.http.mount({ path: relay.path, methods: relay.methods, handle: (req, rest, peer) => answerRelay(req, rest, rooms, peer.address) });
    mountEndpoints<Pick<HandlerOptions, "loginPage">>(
      ctx,
      [zuLogin],
      config.loginPage === undefined ? {} : { loginPage: config.loginPage },
    );
    if (did.dev) mountEndpoints(ctx, [devHandle(did, this.nonces)], {});
  }
}

/** Development only: a DID takes a .localhost handle on its own word. A city's rule decides this for real. */
function devHandle(did: DidService, nonces: NonceStore): Endpoint<object> {
  const handles: HandleTable = did.handles;
  return {
    path: "dev-handle",
    methods: ["POST"],
    async handle(req) {
      const by = await requireDid(req, { isCurrentKey: (who, pub) => did.resolver.isCurrentKey(who, pub), nonces, dev: true });
      const handle = (await req.text()).trim().toLowerCase();
      if (!handle.endsWith(".localhost")) return problem(400, "development handles end with .localhost");
      handles.set(handle, by);
      return new Response(null, { status: 204 });
    },
  };
}
