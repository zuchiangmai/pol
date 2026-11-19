/* OCR 的主线程客户端：消息变成 Promise，进度回调，worker 出错或崩溃时都以 OcrError 失败。 */
import { describe, expect, it } from "vitest";
import { createOcrClient, OcrError, type OcrWorkerLike } from "../../../src/views/health/ocr-client.ts";
import type { OcrEvent, OcrRequest } from "../../../src/views/health/ocr-protocol.ts";

function fake(script: (m: OcrRequest, reply: (e: OcrEvent) => void) => void) {
  const log: OcrRequest[] = [];
  let terminated = 0;
  const w: OcrWorkerLike = {
    onmessage: null,
    onerror: null,
    terminate: () => void terminated++,
    postMessage(m) {
      log.push(m);
      queueMicrotask(() => script(m, (e) => w.onmessage?.({ data: e })));
    },
  };
  return { w, log, terminated: () => terminated };
}
const img = { data: new Uint8ClampedArray(16), width: 2, height: 2 };

describe("ocr client", () => {
  it("prepares with download progress, then recognises with line progress", async () => {
    const f = fake((m, reply) => {
      if (m.op === "prepare") {
        reply({ id: m.id, evt: "download", done: 5, total: 10 });
        reply({ id: m.id, evt: "ready" });
      } else {
        reply({ id: m.id, evt: "progress", done: 1, total: 2 });
        reply({ id: m.id, evt: "lines", lines: [{ text: "a", box: { x: 0, y: 0, w: 1, h: 1 }, score: 1 }] });
      }
    });
    const c = createOcrClient(() => f.w);
    const dl: number[] = [];
    await c.prepare("https://api.example.com", (d, t) => dl.push(d / t));
    expect(dl).toEqual([0.5]);
    const pr: number[] = [];
    const lines = await c.recognize(img, (d, t) => pr.push(d / t));
    expect(lines.map((l) => l.text)).toEqual(["a"]);
    expect(pr).toEqual([0.5]);
    expect(f.log.map((m) => m.op)).toEqual(["prepare", "recognize"]);
    c.close();
    expect(f.terminated()).toBe(1);
  });

  it("prepares the matching model and asks for matches", async () => {
    const f = fake((m, reply) => {
      if (m.op === "prepareMatch") reply({ id: m.id, evt: "ready" });
      else if (m.op === "match") reply({ id: m.id, evt: "matches", matches: m.items.map(() => [{ code: "x", score: 0.9 }]) });
    });
    const c = createOcrClient(() => f.w);
    await c.prepareMatch("https://api.example.com");
    expect(await c.match([{ name: "葡萄糖", unit: "mmol/L" }], [{ code: "x:ocr/a", name: "A", unit: "" }])).toEqual([[{ code: "x", score: 0.9 }]]);
    expect(f.log.map((m) => m.op)).toEqual(["prepareMatch", "match"]);
    expect((f.log[1] as { extra: unknown[] }).extra).toHaveLength(1);
  });

  it("turns a worker error into an OcrError with its code and detail", async () => {
    const f = fake((m, reply) => reply({ id: m.id, evt: "error", code: "engine", detail: "no backend" }));
    await expect(createOcrClient(() => f.w).prepare("x")).rejects.toMatchObject({ code: "engine", detail: "no backend" });
  });

  it("turns a worker error into an OcrError with its code", async () => {
    const f = fake((m, reply) => reply({ id: m.id, evt: "error", code: "integrity" }));
    const c = createOcrClient(() => f.w);
    await expect(c.prepare("x")).rejects.toMatchObject({ name: "OcrError", code: "integrity" });
  });

  it("fails everything that is waiting when the worker crashes or is closed", async () => {
    const f = fake(() => {});
    const c = createOcrClient(() => f.w);
    const p = c.recognize(img);
    f.w.onerror?.({});
    await expect(p).rejects.toBeInstanceOf(OcrError);
    const q = c.prepare("x");
    c.close();
    await expect(q).rejects.toMatchObject({ code: "crash" });
  });
});
