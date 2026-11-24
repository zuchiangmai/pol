// host-records (ARCHITECTURE.md "Kernel and default plugins"): receiving, keeping and answering for
// records, one SQLite file per person (zumind 0098), `ctx.records`. Mounts
// zu-recs. Each record that arrives is announced on `live`, for zu-live.

import { mkdirSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { type CredentialStore, cityKeys, type KeyStore, solaCredentials } from "@pol/svc-kit";
import type { Cid, Header, Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type MadeBlobs, madeBlobs, openBlob, putBlob, type Upload } from "../blobs.ts";
import { deliver, type HostOptions, type Stat } from "../deliver.ts";
import { LiveBus } from "../live.ts";
import { personDir } from "../person.ts";
import { recs } from "../recs.ts";
import { Storage } from "../storage.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    records: RecordsService;
  }
  interface Events {
    /** A capability event (ARCHITECTURE.md "Device and host sync"): asked just before a verified record is kept; a word refuses it. */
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
  private readonly home: Context;

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "records");
    this.home = ctx;
    const root = resolve(config.data);
    mkdirSync(root, { recursive: true });
    const storage = new Storage(root);
    this.storage = storage;
    ctx.effect(() => () => storage.close(), "record storage");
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

  /** Where one person's SQLite files live under this host's data folder. */
  personDir(did: string): string {
    return personDir(this.storage.root, did);
  }

  /** Opens a blob held under this host's data folder by CID, or undefined when absent. */
  openBlob(cid: Cid): Promise<{ size: number; file: FileHandle } | undefined> {
    return openBlob(this.storage.root, cid);
  }

  /** Blobs produced by a host service, tracked with timestamps under `<data>/<marks>/`. */
  madeBlobs(marks: string): MadeBlobs {
    return madeBlobs(this.storage, marks);
  }

  /** Delivers records directly into this host's storage, checking and announcing as zu-recs does. */
  deliver(request: Value, extra?: Partial<HostOptions>): Promise<Record<string, Stat>> {
    return deliver(this.hostOptions(extra), request);
  }

  /** Stores a blob into this host's storage under the host's rules and limits. */
  putBlob(cid: Cid, body: ReadableStream<Uint8Array> | null, declared?: number, extra?: Partial<HostOptions>): Promise<Upload> {
    return putBlob(this.hostOptions(extra), cid, body, declared);
  }

  /** The city's own provider keys kept under this host's data folder. */
  cityKeys(city: string): KeyStore {
    return cityKeys(this.storage.root, city);
  }

  /** The city's Social Layer credentials kept under this host's data folder. */
  solaCredentials(city: string): CredentialStore {
    return solaCredentials(this.storage.root, city);
  }

  private hostOptions(extra?: Partial<HostOptions>): HostOptions {
    const ctx = this.home;
    return {
      storage: this.storage,
      keys: ctx.did.resolver,
      live: this.live,
      ...(ctx.did.dev ? { dev: true } : {}),
      check: (header, cid) => ctx.bail("records/check", header, cid),
      kept: (header, cid) => ctx.emit("records/kept", header, cid),
      ...extra,
    };
  }
}
