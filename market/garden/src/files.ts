// Every byte 园地 keeps or reads goes through here: a picture in a page, a
// cover, an avatar of the person's own, a video, the files of an uploaded
// site. They belong to the device's file service (ctx.files), which is being
// built and is not given to apps yet. Until it is, each of these says so;
// everything that calls them is written as if they worked, so a site of text
// pages works now and pictures start working the day the service is given.

/** What the file service answers for a file it keeps. */
export interface KeptFile {
  /** The file's CID: the name a page refers to it by. */
  readonly cid: string;
  readonly size: number;
  readonly type: string;
}

/** Where a file is: kept on this device only, delivered to the city's host, or not known here. */
export type FileState = "here" | "delivered" | "unknown";

export const NO_FILES = "files are not carried yet: pictures, videos and uploaded sites wait for the device's file service";

export interface Files {
  /** Keeps `bytes` (of MIME type `type`) on this device, to be delivered to the city's host with the records that refer to them. */
  keep(bytes: Uint8Array, type: string): Promise<KeptFile>;
  /** The bytes of a file kept here or fetched from the city's host. */
  read(cid: string): Promise<{ readonly bytes: Uint8Array; readonly type: string }>;
  /** Where the file is now; answers at once (callers drawing a page catch and show nothing). */
  state(cid: string): FileState;
}

/** The files of the person on this device. For now the file service is not there, and each call says so. */
export function filesOf(): Files {
  return {
    keep: async () => {
      throw new Error(NO_FILES);
    },
    read: async () => {
      throw new Error(NO_FILES);
    },
    state: () => {
      throw new Error(NO_FILES);
    },
  };
}
