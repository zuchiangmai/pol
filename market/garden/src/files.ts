import type { AppServices } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";

interface KeptFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly blob: BlobRef;
}

type FileState = "pending" | "sent" | "refused" | "absent";

export interface Files {
  /** Keeps `bytes` (of MIME type `type`) on this device, to be delivered to the city's host with the records that refer to them. */
  keep(bytes: Uint8Array, type: string): Promise<KeptFile>;
  state(cid: string): Promise<FileState>;
  /** Calls `changed` with a file's CID whenever how it stands changes. */
  watch(changed: (cid: string) => void): () => void;
}

/** 花园's way to the device's file service. */
export function filesOf(service: AppServices["files"]): Files {
  return {
    async keep(bytes, type) {
      const kept = await service.put(bytes, type);
      return { cid: kept.cid, size: kept.size, type: kept.type, blob: kept.ref };
    },
    state: (cid) => service.state(cid),
    watch: (changed) => service.watch(changed),
  };
}
