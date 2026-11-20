// Reading an export on this device, on the page's side (as in V0.2): a worker
// (import.worker.ts) reads the file the person picked or dropped, and the
// nights it finds are handed to the app's model with `keep`, which keeps them
// sealed on this device. The file is read here and goes nowhere else. One
// import at a time; how far it has read is the source `job`.

import { cell, type Source } from "@pol/app-kit";
import type { SleepKind, SleepModel, SleepNight } from "../model.ts";
import type { ReadCode } from "./lib/read.ts";

/** What the worker says: how far it has read (0 to 1), why it could not, or what it found. */
export type Said =
  | { readonly p: number }
  | { readonly err: ReadCode }
  | { readonly done: { readonly kind: SleepKind; readonly nights: readonly SleepNight[] } };

/** The part of a Worker the importer uses; a test gives its own. */
export interface ImportWorker {
  onmessage: ((ev: MessageEvent<Said>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(message: { readonly file: Blob }): void;
  terminate(): void;
}

/** An import under way: how far it has read, 0 to 1. */
export interface Job {
  readonly p: number;
}

export interface Importer {
  /** The import under way, or null. */
  readonly job: Source<Job | null>;
  /**
   * Reads `file` and keeps the nights in it; answers how many days were new. Throws, in source words, when the file
   * is not an export known here, is damaged, holds no sleep, or the nights could not be kept; does nothing while an
   * import is under way (answers null).
   */
  importFile(file: Blob): Promise<number | null>;
  /** Stops the import under way, if any. */
  dispose(): void;
}

/** What the person reads when the worker could not read a file (V0.2's sentences). */
const SAID: Readonly<Record<ReadCode, string>> = {
  nosleep: "文件中没有睡眠数据",
  broken: "文件已损坏，请重新导出",
  unknown: "无法识别此文件",
};

const worker = (): ImportWorker => new Worker(new URL("./import.worker.ts", import.meta.url), { type: "module" }) as ImportWorker;

export function importerOf(model: Pick<SleepModel, "keep">, made: () => ImportWorker = worker): Importer {
  const job = cell<Job | null>(null);
  let running: ImportWorker | undefined;

  const end = (): void => {
    running?.terminate();
    running = undefined;
    job.set(null);
  };

  return {
    job,
    importFile(file) {
      if (running) return Promise.resolve(null);
      job.set({ p: 0 });
      const w = made();
      running = w;
      return new Promise<number | null>((resolve, reject) => {
        const fail = (s: string): void => {
          end();
          reject(new Error(s));
        };
        w.onmessage = ({ data }) => {
          if (running !== w) return;
          if ("p" in data) {
            job.set({ p: data.p });
            return;
          }
          if ("err" in data) return fail(SAID[data.err] ?? SAID.unknown);
          model.keep(data.done.kind, data.done.nights).then(
            (added) => {
              end();
              resolve(added);
            },
            (e: unknown) => {
              console.error(e);
              fail("存储空间不足");
            },
          );
        };
        w.onerror = (e) => {
          console.error(e);
          fail(SAID.unknown);
        };
        w.postMessage({ file });
      });
    },
    dispose: end,
  };
}
