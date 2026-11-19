// What an app keeps with ctx.data is there on the next visit: the sealed
// items and the space's key are read back from the database (data-db.ts).

import { guarded } from "@pol/boot/sandbox";
import { Context } from "cordis";
import { expect, test } from "vitest";
import { DataService } from "../src/data.ts";
import { MemoryDataDb } from "../src/data-db.ts";

const GRANT = { read: ["clock/log"], write: ["clock/log"] };

/** One visit: a device on this database, with an app that may read and write the type. Returns the app's ctx and the way to end the visit. */
async function visit(db: MemoryDataDb): Promise<{ app: Context; end: () => Promise<void> }> {
  const root = new Context();
  root.on("data/db", () => db);
  await root.plugin(DataService, { space: "personal", keep: "memory", name: "pol-data" });
  let app!: Context;
  await root.intercept("data", GRANT).plugin(
    guarded(
      {
        inject: ["data"],
        apply(ctx: Context) {
          app = ctx;
        },
      },
      "clock",
    ),
  );
  return { app, end: async () => void (await root.fiber.dispose()) };
}

test("what was kept is read back on the next visit, and stays sealed in between", async () => {
  const db = new MemoryDataDb();
  const first = await visit(db);
  await first.app.data.write("clock/log", "all", { text: "three openings" });
  await first.end();

  const kept = await db.load();
  expect(kept.map((item) => [item.type, item.key])).toEqual([["clock/log", "all"]]);
  expect(new TextDecoder().decode(kept[0]?.ciphertext)).not.toContain("three openings");

  const second = await visit(db);
  expect(await second.app.data.read("clock/log")).toEqual([{ key: "all", value: { text: "three openings" } }]);
  await second.end();
});

test("an item written again at the same key replaces the one kept", async () => {
  const db = new MemoryDataDb();
  const first = await visit(db);
  await first.app.data.write("clock/log", "all", { text: "one" });
  await first.app.data.write("clock/log", "all", { text: "two" });
  await first.end();
  const second = await visit(db);
  expect(await second.app.data.read("clock/log")).toEqual([{ key: "all", value: { text: "two" } }]);
  await second.end();
});
