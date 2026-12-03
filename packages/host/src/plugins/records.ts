import { mkdirSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { field, fields } from "@pol/boot/config";
import { type CredentialStore, cityKeys, type KeyStore, solaCredentials } from "@pol/svc-kit";
import { type Cid, type Header, NonceStore, type Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type MadeBlobs, madeBlobs, openBlob, putBlob, type Upload } from "../blobs.ts";
import { cells } from "../cells.ts";
import { deliver, type HostOptions, type KeyResolver, type Stat } from "../deliver.ts";
import { LiveBus } from "../live.ts";
import { personDir } from "../person.ts";
import { recs } from "../recs.ts";
import { DEFAULT_MAX_OPEN_STORES, DEFAULT_NEW_PEOPLE_BURST, DEFAULT_NEW_PEOPLE_PER_HOUR, Storage } from "../storage.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    records: RecordsService;
  }
  interface Events {
    "records/check"(header: Header, cid: Cid): Stat | undefined;
    "records/kept"(header: Header, cid: Cid): void;
  }
}

export interface RecordsConfig {
  /** Where records and files are kept; relative paths are from the working directory. */
  readonly data: string;
  /** The most person databases open at once (three files each); the least recently used close past it. */
  readonly maxOpenStores: number;
  /** How many people the host holds nothing of yet it takes on at once; past it they are `busy`. */
  readonly newPeopleBurst: number;
  /** How many such people an hour it takes on once those are used. */
  readonly newPeoplePerHour: number;
}

export default class RecordsService extends Service {
  static readonly inject = ["http", "did"];
  static readonly Config = fields<RecordsConfig>({
    data: field.string(".pol-data"),
    maxOpenStores: field.integer(8, 1_000_000, DEFAULT_MAX_OPEN_STORES),
    newPeopleBurst: field.integer(1, 1_000_000, DEFAULT_NEW_PEOPLE_BURST),
    newPeoplePerHour: field.integer(1, 1_000_000, DEFAULT_NEW_PEOPLE_PER_HOUR),
  });

  readonly storage: Storage;
  readonly live = new LiveBus();
  readonly keys: KeyResolver;
  readonly dev: boolean;
  private readonly fallbackNonces = new NonceStore();
  private readonly home: Context;
  private readonly emitKept: (header: Header, cid: Cid) => void;

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "records");
    this.home = ctx;
    this.emitKept = (header, cid) => ctx.emit("records/kept", header, cid);
    this.keys = ctx.did.resolver;
    this.dev = ctx.did.dev;
    const root = resolve(config.data);
    mkdirSync(root, { recursive: true });
    const log = ctx.logger("records");
    const storage = new Storage(root, {
      maxOpenStores: config.maxOpenStores,
      newPeopleBurst: config.newPeopleBurst,
      newPeoplePerHour: config.newPeoplePerHour,
      log: (line) => log.info(line),
    });
    this.storage = storage;
    const unbindLive = storage.bindLive(this.live);
    const unbindKept = storage.onReleased(this.emitKept);
    ctx.effect(
      () => () => {
        unbindLive();
        unbindKept();
        storage.close();
      },
      "record storage",
    );
    const recordsSvc = this;
    const shared = {
      storage,
      keys: this.keys,
      get nonces() {
        return recordsSvc.nonces;
      },
      origins: ctx.http.origins,
      live: this.live,
      dev: this.dev,
    };
    mountEndpoints(ctx, [recs], {
      ...shared,
      check: (header, cid) => ctx.bail("records/check", header, cid),
      kept: this.emitKept,
    });
    mountEndpoints(ctx, [cells], shared);
    log.info("data in %s", root);
  }

  /** Shared host nonce store for one-time authentication statements. */
  get nonces(): NonceStore {
    return this.home.get("auth")?.nonces ?? this.fallbackNonces;
  }

  /** Legacy actor directory path under this host's data folder. */
  personDir(did: string): string {
    return personDir(this.storage.root, did);
  }

  /** Exact bytes of headers and owned bodies kept for `did` in `host.sqlite`. */
  recordBytes(did: string): number {
    return this.storage.recordBytes(did);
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
      kept: this.emitKept,
      ...extra,
    };
  }
}
