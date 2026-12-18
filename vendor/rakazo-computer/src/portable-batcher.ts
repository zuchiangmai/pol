// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// extracted pure workspace transfer batching helpers from computer-workspace.ts without Prisma/SandboxProvider dependencies,
// and declared PortableFileBatcher fields explicitly to satisfy TypeScript `erasableSyntaxOnly`.

import type { PortableFile } from "./types.ts";
import { shouldSkipPortableWorkspaceFile } from "./workspace-save-policy.ts";

export const PORTABLE_TRANSFER_BATCH_BYTES = 8 * 1024 * 1024;

const TEAM_BOT_FOLDER_NAME = /^[A-Za-z0-9_-]+$/;

/** A bot id that names exactly one folder under bots/ on a Team Computer. */
export function isTeamBotFolderName(botId: string): boolean {
  return TEAM_BOT_FOLDER_NAME.test(botId);
}

/**
 * Groups workspace files into transfer batches of at most `maxFiles` files and
 * PORTABLE_TRANSFER_BATCH_BYTES, or one file when it alone is larger. The caller sends
 * each batch `add` hands back, which may be empty, and finally what `take` returns.
 */
export class PortableFileBatcher<T> {
  private readonly maxFiles: number;
  private readonly size: (file: T) => number;
  private files: T[] = [];
  private bytes = 0;

  constructor(maxFiles: number, size: (file: T) => number) {
    this.maxFiles = maxFiles;
    this.size = size;
  }

  /** Adds `file`, first handing back the current batch when `file` would overflow it. */
  add(file: T): T[] | undefined {
    const size = this.size(file);
    const full =
      this.files.length >= this.maxFiles || this.bytes + size > PORTABLE_TRANSFER_BATCH_BYTES
        ? this.take()
        : undefined;
    this.files.push(file);
    this.bytes += size;
    return full;
  }

  /** The batch so far, leaving an empty one. */
  take(): T[] {
    const files = this.files;
    this.files = [];
    this.bytes = 0;
    return files;
  }
}

/**
 * `items` in the non-empty transfer batches {@link PortableFileBatcher} groups them into, each
 * made only when the caller asks for it.
 */
export function* batchesOf<T>(
  items: Iterable<T>,
  maxFiles: number,
  size: (item: T) => number,
): Generator<T[]> {
  const batcher = new PortableFileBatcher<T>(maxFiles, size);
  for (const item of items) {
    const full = batcher.add(item);
    if (full?.length) yield full;
  }
  const last = batcher.take();
  if (last.length) yield last;
}

/**
 * Writes an imported workspace in transfer batches of at most `maxFiles` files, leaving out the
 * files a save never carries. With `signal`, an abort stops it before the next file or batch.
 */
export async function writePortableFilesInBatches(
  files: AsyncIterable<PortableFile>,
  maxFiles: number,
  write: (batch: PortableFile[]) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const batcher = new PortableFileBatcher<PortableFile>(
    maxFiles,
    (file) => file.content.byteLength,
  );
  const flush = async (batch: PortableFile[]) => {
    if (!batch.length) return;
    signal?.throwIfAborted();
    await write(batch);
  };
  for await (const file of files) {
    if (shouldSkipPortableWorkspaceFile(file.path)) continue;
    signal?.throwIfAborted();
    const full = batcher.add(file);
    if (full) await flush(full);
  }
  signal?.throwIfAborted();
  await flush(batcher.take());
}
