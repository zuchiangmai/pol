import type { BlobRef } from "@pol/zu";

/**
 * How a file stands: kept here and not on the host yet (`pending`); on the
 * host (`sent`); kept here and refused by the host (`refused`); not on this
 * device (`absent`), which says nothing of the host.
 */
export type FileState = "pending" | "sent" | "refused" | "absent";

/** A file kept with `put`. `ref` is what a record's body holds to refer to it. */
export interface KeptFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly ref: BlobRef;
}
