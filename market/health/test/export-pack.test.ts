import { expect, it } from "vitest";
import { collect, packExport, unpackExport } from "../src/client/lib/health/export/pack.ts";

it("calls a backup cut between two chunks cut short, not locked with another password", async () => {
  const opts = { iter: 1, chunk: 64 };
  const chunks: Uint8Array[] = [];
  for await (const c of packExport([{ name: "a", data: new Uint8Array(500).fill(7) }], "password", opts)) chunks.push(c);
  expect((await collect(unpackExport(chunks, "password"))).get("a")).toHaveLength(500);
  await expect(collect(unpackExport(chunks.slice(0, 3), "password"))).rejects.toMatchObject({ code: "truncated" });
  await expect(collect(unpackExport(chunks.slice(0, 3), "other"))).rejects.toMatchObject({ code: "auth" });
  await expect(collect(unpackExport(chunks, "other"))).rejects.toMatchObject({ code: "auth" });
});
