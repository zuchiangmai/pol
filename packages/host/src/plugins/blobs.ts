// host-blobs (ARCHITECTURE.md "Kernel and default plugins"): files, once per CID, `ctx.blobs`.
// Mounts zu-blob/ (upload) and rasl/ (fetch by CID).

import { type Context, Service } from "cordis";
import { rasl } from "../rasl.ts";
import { upload } from "../upload.ts";
import { mountEndpoints } from "./http.ts";

declare module "cordis" {
  interface Context {
    blobs: BlobsService;
  }
}

export default class BlobsService extends Service {
  static readonly inject = ["http", "records", "did"];

  constructor(ctx: Context) {
    super(ctx, "blobs");
    const { storage } = ctx.records;
    mountEndpoints(ctx, [upload], { storage, keys: ctx.did.resolver });
    mountEndpoints(ctx, [rasl], { storage });
  }
}
