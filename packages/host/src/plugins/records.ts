import { mkdirSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { field, fields, type LiveFields, type Volatile } from "@pol/boot/config";
import { type CredentialStore, cityKeys, type KeyStore, solaCredentials } from "@pol/svc-kit";
import { type Cid, type Header, NonceStore, type Value } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type MadeBlobs, madeBlobs, openBlob, putBlob, type Upload } from "../blobs.ts";
import { deliver, type HostOptions, type KeyResolver, type Stat } from "../deliver.ts";
import { LiveBus } from "../live.ts";
import { personDir } from "../person.ts";
import { recs } from "../recs.ts";
import { DEFAULT_MAX_OPEN_STORES, DEFAULT_NEW_PEOPLE_BURST, DEFAULT_NEW_PEOPLE_PER_HOUR, Storage } from "../storage.ts";
import type {} from "./blobs.ts";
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
  readonly data: string;
  readonly maxOpenStores: number;
  readonly newPeopleBurst: Volatile<number>;
  readonly newPeoplePerHour: Volatile<number>;
}

export default class RecordsService extends Service {
  static readonly inject = ["http", "did"];
  static readonly Config = fields<RecordsConfig>({
    data: field.string(".pol-data"),
    maxOpenStores: field.integer(8, 1_000_000, DEFAULT_MAX_OPEN_STORES),
    newPeopleBurst: field.volatile(field.integer(1, 1_000_000, DEFAULT_NEW_PEOPLE_BURST)),
    newPeoplePerHour: field.volatile(field.integer(1, 1_000_000, DEFAULT_NEW_PEOPLE_PER_HOUR)),
  });

  readonly storage: Storage;
  readonly live = new LiveBus();
  readonly keys: KeyResolver;
  readonly dev: boolean;
  private readonly fallbackNonces = new NonceStore();
  private readonly home: Context;
  private readonly emitKept: (header: Header, cid: Cid) => void;

  constructor(ctx: Context, config: LiveFields<RecordsConfig>) {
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
    mountEndpoints(ctx, [recs], {
      storage,
      keys: this.keys,
      get nonces() {
        return recordsSvc.nonces;
      },
      get origins() {
        return ctx.http.origins;
      },
      live: this.live,
      dev: this.dev,
      check: (header, cid) => ctx.bail("records/check", header, cid),
      kept: this.emitKept,
    });
    log.info("data in %s", root);
  }

  get nonces(): NonceStore {
    return this.home.get("auth")?.nonces ?? this.fallbackNonces;
  }

  personDir(did: string): string {
    return personDir(this.storage.root, did);
  }

  recordBytes(did: string): number {
    return this.storage.recordBytes(did);
  }

  openBlob(cid: Cid): Promise<{ size: number; file: FileHandle } | undefined> {
    return openBlob(this.storage.root, cid);
  }

  madeBlobs(marks: string): MadeBlobs {
    return madeBlobs(this.storage, marks);
  }

  deliver(request: Value, extra?: Partial<HostOptions>): Promise<Record<string, Stat>> {
    return deliver(this.hostOptions(extra), request);
  }

  putBlob(cid: Cid, body: ReadableStream<Uint8Array> | null, declared?: number, extra?: Partial<HostOptions>): Promise<Upload> {
    return putBlob(this.hostOptions(extra), cid, body, declared);
  }

  cityKeys(city: string): KeyStore {
    return cityKeys(this.storage.root, city);
  }

  solaCredentials(city: string): CredentialStore {
    return solaCredentials(this.storage.root, city);
  }

  private hostOptions(extra?: Partial<HostOptions>): HostOptions {
    const ctx = this.home;
    const blobs = ctx.get("blobs");
    return {
      storage: this.storage,
      keys: ctx.did.resolver,
      live: this.live,
      ...(ctx.did.dev ? { dev: true } : {}),
      ...(blobs
        ? {
            maxBlobBytes: blobs.maxBlobBytes,
            maxBlobTotalBytes: blobs.maxBlobTotalBytes,
            recorderBlobTotalBytes: blobs.recorderBlobTotalBytes,
            isRecorder: (did: string) => blobs.isRecorder(did),
          }
        : {}),
      blobStored: (cid, size) => ctx.emit("blobs/stored", cid, size),
      check: (header, cid) => ctx.bail("records/check", header, cid),
      kept: this.emitKept,
      ...extra,
    };
  }
}
