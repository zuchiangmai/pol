import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import type { DemosCtx } from "../src/studio.ts";

test.each([0, 30])("restores %i unused assistants without reading any conversation or dispatching work", async (count) => {
  const me = "did:zu:writer";
  const city = "did:zu:city";
  const config = { city, me, offline: true, roles: ["coordinator"] } as const;
  const device = start(demos, config);
  await device.settle();
  const save = device.model<DemosModel>("demos").commands.saveBot.run;
  for (let i = 0; i < count; i++) expect((await save({ id: `reader-${i}`, name: "Reader" })).ok).toBe(true);
  const rows = await device.ctx.data.read("demos/bots");
  device.dispose();
  const fresh = start(
    {
      ...demos,
      apply(ctx: DemosCtx) {
        for (const row of rows) void ctx.data.write("demos/bots", row.key, row.value);
        demos.apply(ctx);
      },
    },
    config,
  );
  try {
    await fresh.settle();
    const model = fresh.model<DemosModel>("demos");
    await model.commands.bots.run({});
    const restored = model.sources.state.getSnapshot().bots.filter((bot) => bot.name === "Reader");
    expect(new Set(restored.map((bot) => bot.id)).size).toBe(count);
    expect(fresh.calls.filter((c) => ["get", "view", "start", "say", "routine-save"].includes(c.call))).toEqual([]);
    expect(fresh.records("demos/bot")).toEqual([]);
  } finally {
    fresh.dispose();
  }
});
