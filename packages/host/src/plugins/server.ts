// The host as one row (migration step 2): storage, keys, handles, the live
// bus, the login relay and the HTTP server, closed when the row unloads.
// Step 3 splits it into host-http and the services ARCHITECTURE.md lists.
// The service table is the svc registry's, so `ctx.svc.provide` shows in zu-svc.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { DidResolver, NonceStore } from "@pol/zu";
import type { Context } from "cordis";
import { requireDid } from "../auth.ts";
import { endpoints } from "../endpoints.ts";
import { HandleTable } from "../handles.ts";
import { createHandler, listen } from "../http.ts";
import { LiveBus } from "../live.ts";
import { Relay } from "../relay.ts";
import { type Endpoint, problem } from "../respond.ts";
import { Storage } from "../storage.ts";

export const name = "host";
export const inject = ["svc"];

export interface Config {
  readonly port: number;
  readonly hostname: string;
  /** Where the host keeps its data; relative paths are from the working directory. */
  readonly data: string;
  /** The did:zu directory. Never a development one in production. */
  readonly directory: string;
  /** The https URL of the login page this host names at zu-login. */
  readonly loginPage: string | undefined;
  /** Other origins this host answers under, for the `aud` of statements; behind a proxy, the public one. */
  readonly origins: readonly string[];
  /** Development: did:web:localhost, .localhost handles, no key cache. */
  readonly dev: boolean;
}

export const Config = fields<Config>({
  port: field.integer(0, 65535, 4100),
  hostname: field.string("127.0.0.1"),
  data: field.string(".pol-data"),
  directory: field.string("https://plc.zuzalu.ink"),
  loginPage: field.optional(field.string()),
  origins: field.strings([]),
  dev: field.boolean(false),
});

export async function apply(ctx: Context, config: Config): Promise<void> {
  const root = resolve(config.data);
  mkdirSync(root, { recursive: true });
  const keys = new DidResolver({ directory: config.directory, refreshMs: config.dev ? 0 : 10_000, dev: config.dev });
  const handles = new HandleTable(root);
  const nonces = new NonceStore();
  const list = config.dev ? [...endpoints, devHandle(keys, handles, nonces)] : endpoints;
  const handler = createHandler(
    {
      storage: new Storage(root),
      keys,
      handles,
      nonces,
      live: new LiveBus(),
      relay: new Relay(),
      services: ctx.svc.services,
      origins: config.origins,
      dev: config.dev,
      ...(config.loginPage === undefined ? {} : { loginPage: config.loginPage }),
    },
    list,
  );
  const server = await listen(handler, config.port, config.hostname);
  ctx.effect(
    () => () => {
      // zu-live answers never end by themselves.
      server.closeAllConnections();
      server.close();
    },
    "host server",
  );
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : config.port;
  ctx.logger("host").info("listening on http://%s:%d, data in %s", config.hostname, port, root);
}

/** Development only: a DID takes a .localhost handle on its own word. A city's rule decides this for real. */
function devHandle(keys: DidResolver, handles: HandleTable, nonces: NonceStore): Endpoint {
  return {
    path: "dev-handle",
    methods: ["POST"],
    async handle(req) {
      const did = await requireDid(req, { isCurrentKey: (by, pub) => keys.isCurrentKey(by, pub), nonces, dev: true });
      const handle = (await req.text()).trim().toLowerCase();
      if (!handle.endsWith(".localhost")) return problem(400, "development handles end with .localhost");
      handles.set(handle, did);
      return new Response(null, { status: 204 });
    },
  };
}
