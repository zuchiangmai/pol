// The rest of the host as one row (migration step 3, under way): storage,
// keys, handles, the live bus and the login relay, with every Zu endpoint
// mounted on `ctx.http`. Unloading the row takes the endpoints away. The next
// slices move each group of endpoints into its own plugin and service
// (ARCHITECTURE.md "内核"). The service table is the svc registry's, so
// `ctx.svc.provide` shows in zu-svc.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { DidResolver, NonceStore } from "@pol/zu";
import type { Context } from "cordis";
import { requireDid } from "../auth.ts";
import { endpoints } from "../endpoints.ts";
import { HandleTable } from "../handles.ts";
import { LiveBus } from "../live.ts";
import { Relay } from "../relay.ts";
import { type Endpoint, type HandlerOptions, problem } from "../respond.ts";
import { Storage } from "../storage.ts";

export const name = "host";
export const inject = ["svc", "http"];

export interface Config {
  /** Where the host keeps its data; relative paths are from the working directory. */
  readonly data: string;
  /** The did:zu directory. Never a development one in production. */
  readonly directory: string;
  /** The https URL of the login page this host names at zu-login. */
  readonly loginPage: string | undefined;
  /** Development: did:web:localhost, .localhost handles, no key cache. */
  readonly dev: boolean;
}

export const Config = fields<Config>({
  data: field.string(".pol-data"),
  directory: field.string("https://plc.zuzalu.ink"),
  loginPage: field.optional(field.string()),
  dev: field.boolean(false),
});

export function apply(ctx: Context, config: Config): void {
  const root = resolve(config.data);
  mkdirSync(root, { recursive: true });
  const keys = new DidResolver({ directory: config.directory, refreshMs: config.dev ? 0 : 10_000, dev: config.dev });
  const handles = new HandleTable(root);
  const nonces = new NonceStore();
  const opts: HandlerOptions = {
    storage: new Storage(root),
    keys,
    handles,
    nonces,
    live: new LiveBus(),
    relay: new Relay(),
    services: ctx.svc.services,
    origins: ctx.http.origins,
    dev: config.dev,
    ...(config.loginPage === undefined ? {} : { loginPage: config.loginPage }),
  };
  const list = config.dev ? [...endpoints, devHandle(keys, handles, nonces)] : endpoints;
  for (const endpoint of list) {
    ctx.http.mount({ path: endpoint.path, methods: endpoint.methods, handle: (req, rest) => endpoint.handle(req, rest, opts) });
  }
  ctx.logger("host").info("%d endpoints, data in %s", list.length, root);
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
