// host-records (ARCHITECTURE.md "内核"): receiving, keeping and answering for
// records, one SQLite file per person (zumind 0098), `ctx.records`. Mounts
// zu-recs, and pol-log for the logs of the cities whose public data the host
// collects (zumind 0148; the cities row opens its city's log). Each record
// that arrives is announced on `live`, for zu-live.

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import type { Cid, Header } from "@pol/zu";
import { type Context, Service } from "cordis";
import type { Stat } from "../deliver.ts";
import { LiveBus } from "../live.ts";
import { polLog } from "../pol-log.ts";
import { recs } from "../recs.ts";
import { Storage } from "../storage.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    records: RecordsService;
  }
  interface Events {
    /** A capability event (ARCHITECTURE.md "事件"): asked just before a verified record is kept; a word refuses it. */
    "records/check"(header: Header, cid: Cid): Stat | undefined;
    /** A record event: a record was kept for the first time, its body with it when it came. */
    "records/kept"(header: Header, cid: Cid): void;
  }
}

export interface RecordsConfig {
  /** Where records and files are kept; relative paths are from the working directory. */
  readonly data: string;
}

export default class RecordsService extends Service {
  static readonly inject = ["http", "did"];
  static readonly Config = fields<RecordsConfig>({ data: field.string(".pol-data") });

  readonly storage: Storage;
  readonly live = new LiveBus();

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "records");
    const root = resolve(config.data);
    mkdirSync(root, { recursive: true });
    const storage = new Storage(root);
    this.storage = storage;
    ctx.effect(() => () => storage.close(), "record storage");
    mountEndpoints(ctx, [polLog], { storage });
    mountEndpoints(ctx, [recs], {
      storage,
      keys: ctx.did.resolver,
      live: this.live,
      dev: ctx.did.dev,
      check: (header, cid) => ctx.bail("records/check", header, cid),
      kept: (header, cid) => ctx.emit("records/kept", header, cid),
    });
    ctx.logger("records").info("data in %s", root);
  }
}
