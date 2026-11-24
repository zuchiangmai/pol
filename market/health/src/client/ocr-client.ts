/* 主线程这一端：起 ocr.worker，把请求变成 Promise。第一次用才起 worker、才加载 onnxruntime；用完 close() 收掉（内存）。 */
import type { MatchItem, Suggestion } from "./lib/health/ocr/match.ts";
import type { Img, OcrLine } from "./lib/health/ocr/types.ts";
import { type ExtraMetric, isOcrEvent, type OcrCall, type OcrEvent, type OcrRequest } from "./ocr-protocol.ts";

export interface OcrWorkerLike {
  postMessage(m: OcrRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export class OcrError extends Error {
  code: "network" | "integrity" | "engine" | "image" | "crash";
  detail: string | undefined;
  constructor(code: "network" | "integrity" | "engine" | "image" | "crash", detail?: string) {
    super(code);
    this.code = code;
    this.detail = detail;
    this.name = "OcrError";
  }
}

export interface OcrClient {
  /** 下载并核对模型、建会话。重复调用很快 */
  prepare(base: string, onDownload?: (done: number, total: number) => void): Promise<void>;
  recognize(img: Img, onProgress?: (done: number, total: number) => void): Promise<OcrLine[]>;
  /** 下载并核对向量模型（匹配用）。失败不影响识别 */
  prepareMatch(base: string, onDownload?: (done: number, total: number) => void): Promise<void>;
  /** 给每一项找指标候选（已按单位过滤、按相似度排好） */
  match(items: MatchItem[], extra?: ExtraMetric[]): Promise<Suggestion[][]>;
  close(): void;
}

const realWorker = (): OcrWorkerLike => {
  const w = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
  let onMessage: OcrWorkerLike["onmessage"] = null;
  let onError: OcrWorkerLike["onerror"] = null;
  return {
    postMessage: (m, transfer) => w.postMessage(m, transfer ?? []),
    terminate: () => w.terminate(),
    get onmessage() {
      return onMessage;
    },
    set onmessage(fn) {
      onMessage = fn;
      w.onmessage = fn ? (ev) => fn(ev) : null;
    },
    get onerror() {
      return onError;
    },
    set onerror(fn) {
      onError = fn;
      w.onerror = fn ? (ev) => fn(ev) : null;
    },
  };
};

export function createOcrClient(spawn: () => OcrWorkerLike = realWorker): OcrClient {
  let worker: OcrWorkerLike | null = null;
  let next = 1;
  const waiting = new Map<number, { on: (e: OcrEvent) => void; fail: (e: OcrError) => void }>();
  const ensure = (): OcrWorkerLike => {
    if (worker) return worker;
    const w = spawn();
    w.onmessage = (e) => {
      if (isOcrEvent(e.data)) waiting.get(e.data.id)?.on(e.data);
    };
    w.onerror = () => {
      for (const [id, x] of [...waiting]) {
        waiting.delete(id);
        x.fail(new OcrError("crash"));
      }
      worker = null;
    };
    worker = w;
    return w;
  };
  const call = <T>(req: OcrCall, transfer: Transferable[], onEvent: (e: OcrEvent, ok: (v: T) => void) => void): Promise<T> =>
    new Promise<T>((ok, no) => {
      const id = next++;
      const done = (v: T) => {
        waiting.delete(id);
        ok(v);
      };
      waiting.set(id, {
        on(e) {
          if (e.evt === "error") {
            waiting.delete(id);
            no(new OcrError(e.code, e.detail));
          } else onEvent(e, done);
        },
        fail(e) {
          no(e);
        },
      });
      try {
        ensure().postMessage({ ...req, id } as OcrRequest, transfer);
      } catch {
        waiting.delete(id);
        no(new OcrError("crash"));
      }
    });
  return {
    prepare: (base, onDownload) =>
      call<void>({ op: "prepare", base }, [], (e, ok) => {
        if (e.evt === "download") onDownload?.(e.done, e.total);
        else if (e.evt === "ready") ok();
      }),
    recognize: (img, onProgress) =>
      call<OcrLine[]>({ op: "recognize", img }, [img.data.buffer], (e, ok) => {
        if (e.evt === "progress") onProgress?.(e.done, e.total);
        else if (e.evt === "lines") ok(e.lines);
      }),
    prepareMatch: (base, onDownload) =>
      call<void>({ op: "prepareMatch", base }, [], (e, ok) => {
        if (e.evt === "download") onDownload?.(e.done, e.total);
        else if (e.evt === "ready") ok();
      }),
    match: (items, extra = []) =>
      call<Suggestion[][]>({ op: "match", items, extra }, [], (e, ok) => {
        if (e.evt === "matches") ok(e.matches);
      }),
    close() {
      worker?.terminate();
      worker = null;
      for (const [id, x] of [...waiting]) {
        waiting.delete(id);
        x.fail(new OcrError("crash"));
      }
    },
  };
}
