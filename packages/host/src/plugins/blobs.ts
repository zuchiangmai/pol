import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type Cid, hasRole } from "@pol/zu";
import { type Context, Service } from "cordis";
import { DEFAULT_MAX_BLOB_BYTES, DEFAULT_MAX_BLOB_TOTAL_BYTES, DEFAULT_RECORDER_BLOB_TOTAL_BYTES } from "../blobs.ts";
import { rasl } from "../rasl.ts";
import { upload } from "../upload.ts";
import type {} from "./cities.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    blobs: BlobsService;
  }
  interface Events {
    "blobs/stored"(cid: Cid, size: number): void;
  }
}

export interface BlobsConfig {
  readonly maxBlobBytes: Volatile<number>;
  readonly maxBlobTotalBytes: Volatile<number>;
  readonly recorderBlobTotalBytes: Volatile<number>;
}

export default class BlobsService extends Service {
  static readonly inject = ["http", "records", "did"];
  static readonly Config = fields<BlobsConfig>({
    maxBlobBytes: field.volatile(field.integer(1, Number.MAX_SAFE_INTEGER, DEFAULT_MAX_BLOB_BYTES)),
    maxBlobTotalBytes: field.volatile(field.integer(1, Number.MAX_SAFE_INTEGER, DEFAULT_MAX_BLOB_TOTAL_BYTES)),
    recorderBlobTotalBytes: field.volatile(field.integer(1, Number.MAX_SAFE_INTEGER, DEFAULT_RECORDER_BLOB_TOTAL_BYTES)),
  });

  private readonly home: Context;
  private readonly liveConfig: LiveFields<BlobsConfig>;

  constructor(ctx: Context, config: LiveFields<BlobsConfig> = BlobsService.Config({})) {
    super(ctx, "blobs");
    this.home = ctx;
    this.liveConfig = config;
    const { storage } = ctx.records;
    const svc = this;
    mountEndpoints(ctx, [upload], {
      storage,
      keys: ctx.did.resolver,
      get maxBlobBytes() {
        return svc.maxBlobBytes;
      },
      get maxBlobTotalBytes() {
        return svc.maxBlobTotalBytes;
      },
      get recorderBlobTotalBytes() {
        return svc.recorderBlobTotalBytes;
      },
      isRecorder: (did) => svc.isRecorder(did),
      blobStored: (cid, size) => ctx.emit("blobs/stored", cid, size),
    });
    mountEndpoints(ctx, [rasl], { storage });
  }

  get maxBlobBytes(): number {
    return readLive(this.liveConfig.maxBlobBytes);
  }

  get maxBlobTotalBytes(): number {
    return readLive(this.liveConfig.maxBlobTotalBytes);
  }

  get recorderBlobTotalBytes(): number {
    return readLive(this.liveConfig.recorderBlobTotalBytes);
  }

  isRecorder(did: string): boolean {
    const cities = this.home.get("cities");
    const cityDid = cities?.city();
    if (cityDid === undefined || !cities) return false;
    if (did === cityDid) return true;
    const state = cities.state(cityDid);
    return hasRole(state, did, "coordinator") || hasRole(state, did, "curator");
  }
}
