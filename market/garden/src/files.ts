// Every byte 园地 keeps or reads goes through here: a picture in a page, a
// cover, an avatar of the person's own, a video. They are the device's file
// service (ctx.files): a file is kept on this device at once, and given to the
// city's host after a record that refers to it, so a version of the site lists
// each file with the blob reference `keep` gave (records.ts). The editor reads
// a file's bytes here; a visitor's page shows one by its CID (os.file).

import type { AppServices } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";

/** What the file service answers for a file it keeps. */
export interface KeptFile {
  /** The file's CID: the name a page refers to it by. */
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  /** What a record holds to refer to it. */
  readonly blob: BlobRef;
}

/** How a file stands (the device's FileState): here and not on the host yet, on the host, refused by it, not here. */
export type FileState = "pending" | "sent" | "refused" | "absent";

/** Why an uploaded site (V0.2's 上传网页) is not taken: see uploadSite in site.ts. */
export const NO_UPLOAD =
  "uploaded sites are not served yet: the city's host serves a file only by its CID, as bytes of no type, not a site's pages at its paths";

export interface Files {
  /** Keeps `bytes` (of MIME type `type`) on this device, to be delivered to the city's host with the records that refer to them. */
  keep(bytes: Uint8Array, type: string): Promise<KeptFile>;
  /** The bytes of a file kept here, or fetched from the city's host; undefined when neither has it now. */
  read(cid: string): Promise<Uint8Array | undefined>;
  state(cid: string): Promise<FileState>;
  /** Calls `changed` with a file's CID whenever how it stands changes. */
  watch(changed: (cid: string) => void): () => void;
}

/** 园地's way to the device's file service. */
export function filesOf(service: AppServices["files"]): Files {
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
