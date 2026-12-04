import { describe, expect, it } from "vitest";
import { opfsUsable } from "../src/client/db/key.ts";

describe("whether the page can keep its database", () => {
  it("says no when the browser has getDirectory but refuses it, as Safari private browsing does", async () => {
    const storage = {
      getDirectory: () =>
        Promise.reject(new DOMException("The operation failed for an unknown transient reason (e.g. out of memory).", "UnknownError")),
    };
    expect(await opfsUsable(storage)).toBe(false);
  });

  it("says no without getDirectory, and yes when it opens", async () => {
    expect(await opfsUsable(undefined)).toBe(false);
    const root = {} as FileSystemDirectoryHandle;
    expect(await opfsUsable({ getDirectory: () => Promise.resolve(root) })).toBe(true);
  });
});
