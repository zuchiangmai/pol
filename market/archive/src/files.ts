// Every byte the archive keeps or reads goes through here: pictures, link
// cards' pictures, documents (PDF, PPTX). They are the device's file service
// (ctx.files): a file is kept on this device at once and given to the city's
// host after the record that refers to it. A record names a file by `cid` and
// carries the blob reference `keep` gave in `blob`, which is what lets the
// host take it. A view shows a file by its CID with os.file (FileImage,
// useFile); there is no address to hand it from here.

import type { AppServices } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";

/** Bytes kept, as a record names them: the CID, and the blob reference to put beside it. */
export interface KeptFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly blob: BlobRef;
}

/** How a file stands (the device's FileState): here and not on the host yet, on the host, refused by it, not here. */
export type FileState = "pending" | "sent" | "refused" | "absent";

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
