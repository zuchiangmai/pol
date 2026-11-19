// Every byte the archive keeps or reads goes through here: pictures, link
// cards' pictures, documents (PDF, PPTX). The device's file service
// (ctx.files) is being built; until it is carried, each call says so, and
// the rest of the archive is written as if it worked. Wiring the service is
// a change to this one file.

/** Bytes kept, as a record names them. */
export interface KeptFile {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
}

/** Where a file is: on this device, on its way, nowhere to be had, or not known. */
export type FileState = "here" | "coming" | "missing" | "unknown";

export interface ArchiveFiles {
  /** Keeps the bytes (on this device first, then with the city's host); their content id. */
  keep(bytes: Uint8Array, type: string): Promise<KeptFile>;
  /** The bytes of a content id, fetched from the city's host when this device has not got them; undefined when no one has. */
  read(cid: string): Promise<Uint8Array | undefined>;
  /** Where the bytes of a content id are now. */
  state(cid: string): FileState;
  /** An address a page can draw or download the bytes from. */
  href(cid: string): string;
}

const NOT_YET = "files are not carried yet";

/** The archive's way to the device's file service. `service` is ctx.files once it exists. */
export function filesOf(_service?: unknown): ArchiveFiles {
  return {
    keep: async () => {
      throw new Error(NOT_YET);
    },
    read: async () => {
      throw new Error(NOT_YET);
    },
    state: () => {
      throw new Error(NOT_YET);
    },
    href: () => {
      throw new Error(NOT_YET);
    },
  };
}

/** The address to draw a picture from, or "" when there is none to draw (also while files are not carried). */
export function drawable(files: ArchiveFiles, cid: string | undefined): string {
  if (cid === undefined || cid === "") return "";
  try {
    return files.href(cid);
  } catch {
    return "";
  }
}
