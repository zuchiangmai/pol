// host-did (ARCHITECTURE.md "Kernel and default plugins"): resolving DIDs and the handles this host
// confirms, `ctx.did`. Mounts zu-did. One resolver for the host, shared by deliveries, signed calls and
// the cities; what it read is kept in did-cache.sqlite (did-cache.ts) between runs.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { DidResolver, RESOLVER_DEFAULTS } from "@pol/zu";
import { type Context, Service } from "cordis";
import { SqliteDidStore } from "../did-cache.ts";
import { HandleTable, zuDid } from "../handles.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    did: DidService;
  }
}

export interface DidConfig {
  /** Where the handle table is kept; relative paths are from the working directory. */
  readonly data: string;
  /** The did:zu directory. Never a development one in production. */
  readonly directory: string;
  /** Development: did:web:localhost and plain HTTP for it, no key cache. */
  readonly dev: boolean;
  /** How long a DID resolution is used without asking the directory again: a removed key counts for this long. */
  readonly ttlMs: number;
  /**
   * How old a resolution may be and still be used when the directory cannot be reached, so that deliveries of people
   * read before go on; a key removed meanwhile counts until the directory answers again.
   */
  readonly maxStaleMs: number;
  /** The same for signed calls and logins (a key that must be current). */
  readonly maxStaleAuthMs: number;
  /** How long one request to the directory may take. */
  readonly timeoutMs: number;
}

export default class DidService extends Service {
  static readonly inject = ["http"];
  static readonly Config = fields<DidConfig>({
    data: field.string(".pol-data"),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    ttlMs: field.integer(0, 86_400_000, RESOLVER_DEFAULTS.ttlMs),
    maxStaleMs: field.integer(0, 30 * 86_400_000, RESOLVER_DEFAULTS.maxStaleMs),
    maxStaleAuthMs: field.integer(0, 30 * 86_400_000, RESOLVER_DEFAULTS.maxStaleAuthMs),
    timeoutMs: field.integer(100, 120_000, RESOLVER_DEFAULTS.timeoutMs),
  });

  readonly resolver: DidResolver;
  readonly handles: HandleTable;
  readonly directory: string;
  readonly dev: boolean;

  constructor(ctx: Context, config: DidConfig) {
    super(ctx, "did");
    const root = resolve(config.data);
    mkdirSync(root, { recursive: true });
    this.dev = config.dev;
    this.directory = config.directory;
    const kept = new SqliteDidStore(root);
    ctx.effect(() => () => kept.close(), "did cache");
    this.resolver = new DidResolver({
      directory: config.directory,
      refreshMs: config.dev ? 0 : RESOLVER_DEFAULTS.refreshMs,
      dev: config.dev,
      ttlMs: config.ttlMs,
      maxStaleMs: config.maxStaleMs,
      maxStaleAuthMs: config.maxStaleAuthMs,
      timeoutMs: config.timeoutMs,
      store: kept,
    });
    const handles = new HandleTable(root);
    this.handles = handles;
    ctx.effect(() => () => handles.close(), "handle table");
    mountEndpoints(ctx, [zuDid], { handles });
  }
}
