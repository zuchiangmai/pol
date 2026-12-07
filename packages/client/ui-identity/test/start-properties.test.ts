import fc from "fast-check";
import { expect, test } from "vitest";
import { type OpfsPurgeEnv, purgeOpfsAccountRecords } from "../src/start.ts";

const LOCKS = ["none", "free", "busy then free", "never free", "broken"] as const;
const DIRS = ["there", "no storage", "no records", "refuses"] as const;

test("an account's OPFS records are deleted once, under the account's own lock whenever the browser grants it, and still once when it never does; nothing the browser refuses makes the removal throw (fix da0eb0440)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[a-z2-7]{8,24}$/).map((tail) => `did:zu:${tail}`),
      fc.constantFrom(...LOCKS),
      fc.constantFrom(...DIRS),
      async (did, lock, dir) => {
        let holding: string | undefined;
        const asked: string[] = [];
        const attempts: { readonly under: string | undefined }[] = [];
        const removed: { readonly name: string; readonly recursive: boolean }[] = [];
        const env: OpfsPurgeEnv = {
          waitMs: 60_000,
          getDirectory: async () => {
            attempts.push({ under: holding });
            if (dir === "no storage") throw new Error("no OPFS");
            return {
              getDirectoryHandle: async () => {
                if (dir === "no records") throw new Error("NotFoundError");
                return {
                  removeEntry: async (name, options) => {
                    if (dir === "refuses") throw new Error("NoModificationAllowedError");
                    removed.push({ name, recursive: options.recursive });
                  },
                };
              },
            };
          },
          ...(lock === "none"
            ? {}
            : {
                locks: {
                  request: async (name, _options, callback) => {
                    asked.push(name);
                    if (lock === "broken") throw new Error("SecurityError");
                    if (lock === "never free") throw new DOMException("gave up", "AbortError");
                    if (lock === "busy then free") for (let i = 0; i < 3; i++) await Promise.resolve();
                    holding = name;
                    try {
                      await callback();
                    } finally {
                      holding = undefined;
                    }
                  },
                },
              }),
        };

        await expect(purgeOpfsAccountRecords(did, env)).resolves.toBeUndefined();

        const own = `pol-opfs-lock:pol-records:${did}`;
        const granted = lock === "free" || lock === "busy then free";
        expect(asked).toEqual(lock === "none" ? [] : [own]);
        expect(attempts).toEqual([{ under: granted ? own : undefined }]);
        expect(removed).toHaveLength(dir === "there" ? 1 : 0);
        for (const one of removed) expect(one.recursive).toBe(true);

        await purgeOpfsAccountRecords("", env);
        expect(attempts).toHaveLength(1);
      },
    ),
    { numRuns: 100 },
  );
});
