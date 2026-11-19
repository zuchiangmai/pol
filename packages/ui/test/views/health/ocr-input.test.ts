// @vitest-environment node
/* 化验单拍照：把选的文件读成页面图像。读不了的时候要分清是什么原因，用户才知道该怎么办 */
import { File } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Decoders, readInput } from "../../../src/views/health/ocr-input.ts";

const pdf = () => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "report.pdf", { type: "application/pdf" }) as unknown as globalThis.File;
const failing = (e: unknown): Decoders => ({
  image: async () => {
    throw e;
  },
  pdf: async () => {
    throw e;
  },
});

describe("readInput failures", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a PDF that needs a password says so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = Object.assign(new Error("No password given"), { name: "PasswordException" });
    await expect(readInput(pdf(), failing(e))).rejects.toMatchObject({ code: "password" });
  });

  it("a reader that cannot be loaded (stale page, offline) asks for a reload instead of blaming the file", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const msg of ["Failed to fetch dynamically imported module: http://x/pdf.mjs", "Importing a module script failed."]) {
      await expect(readInput(pdf(), failing(new TypeError(msg)))).rejects.toMatchObject({ code: "load" });
    }
  });

  it("anything else is unreadable, and the real error stays in the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const e = new Error("bad xref");
    await expect(readInput(pdf(), failing(e))).rejects.toMatchObject({ code: "unreadable" });
    expect(warn).toHaveBeenCalledWith(expect.any(String), e);
  });
});
