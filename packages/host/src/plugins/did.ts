// host-did (ARCHITECTURE.md "Kernel and default plugins"): resolving DIDs and the handles this host
// confirms, `ctx.did`. Mounts zu-did.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { DidResolver } from "@pol/zu";
import { type Context, Service } from "cordis";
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
}

export default class DidService extends Service {
  static readonly inject = ["http"];
  static readonly Config = fields<DidConfig>({
    data: field.string(".pol-data"),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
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
    this.resolver = new DidResolver({ directory: config.directory, refreshMs: config.dev ? 0 : 10_000, dev: config.dev });
    const handles = new HandleTable(root);
    this.handles = handles;
    ctx.effect(() => () => handles.close(), "handle table");
    mountEndpoints(ctx, [zuDid], { handles });
  }
}
