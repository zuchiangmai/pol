import type { AppServices } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";

/** Bytes kept, as a record names them: the CID, and the blob reference to put beside it. */
export interface KeptFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly blob: BlobRef;
}

type FileState = "pending" | "sent" | "refused" | "absent";

export interface ArchiveFiles {
  /** Keeps the bytes on this device at once; the host gets them after a record refers to them. */
  keep(bytes: Uint8Array, type: string): Promise<KeptFile>;
  /** The bytes of a content id, fetched from the city's host when this device has not got them; undefined when no one has. */
  read(cid: string): Promise<Uint8Array | undefined>;
  state(cid: string): Promise<FileState>;
  /** Calls `changed` with a file's CID whenever how it stands changes. */
  watch(changed: (cid: string) => void): () => void;
}

/** The archive's way to the device's file service. */
export function filesOf(service: AppServices["files"]): ArchiveFiles {
  return {
    async keep(bytes, type) {
      const kept = await service.put(bytes, type);
      return { cid: kept.cid, size: kept.size, type: kept.type, blob: kept.ref };
    },
    read: (cid) => service.read(cid),
    state: (cid) => service.state(cid),
    watch: (changed) => service.watch(changed),
  };
}
