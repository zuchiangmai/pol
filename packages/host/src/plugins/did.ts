import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields, type LiveFields, type Volatile } from "@pol/boot/config";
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
  readonly data: string;
  readonly directory: string;
  readonly dev: boolean;
  readonly ttlMs: Volatile<number>;
  readonly maxStaleMs: Volatile<number>;
  readonly maxStaleAuthMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
}

export default class DidService extends Service {
  static readonly inject = ["http"];
  static readonly Config = fields<DidConfig>({
    data: field.string(".pol-data"),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
    ttlMs: field.volatile(field.integer(0, 86_400_000, RESOLVER_DEFAULTS.ttlMs)),
    maxStaleMs: field.volatile(field.integer(0, 30 * 86_400_000, RESOLVER_DEFAULTS.maxStaleMs)),
    maxStaleAuthMs: field.volatile(field.integer(0, 30 * 86_400_000, RESOLVER_DEFAULTS.maxStaleAuthMs)),
    timeoutMs: field.volatile(field.integer(100, 120_000, RESOLVER_DEFAULTS.timeoutMs)),
  });

  readonly resolver: DidResolver;
  readonly handles: HandleTable;
  readonly directory: string;
  readonly dev: boolean;

  constructor(ctx: Context, config: LiveFields<DidConfig>) {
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
      retryMs: config.dev ? 50 : 1_500,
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
