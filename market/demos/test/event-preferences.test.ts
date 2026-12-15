import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const me = "did:zu:writer";
const city = "did:zu:city";
const muted = { focus: "off", topic: "" } as const;

async function open(kept: readonly { key: string; value: ValueMap }[] = [], account = me, place = city, fail = false) {
  const app: typeof demos = {
    ...demos,
    apply(ctx) {
      demos.apply({
        ...ctx,
        data: {
          ...ctx.data,
          read: async (type) => (type === "demos/connectors" && kept.length > 0 ? [...kept] : ctx.data.read(type)),
          async write(type, key, value) {
            if (fail && type === "demos/connectors") throw new Error("Storage full");
            await ctx.data.write(type, key, value);
          },
        },
      });
    },
  };
  const device = start(app, { me: account, city: place, roles: ["coordinator"], offline: true, hangHost: true });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.status.run({});
  const save = (choice: { focus: "off" | "discover" | "personal"; topic: string }) =>
    model.commands.configure.run({ eventReminders: { city: place, me: account, ...choice } });
  return { device, model, save, choice: () => model.sources.state.getSnapshot().eventReminders };
}

test("muting survives an offline restart without a connection and stays with the same account in the same city", async () => {
  const first = await open();
  expect(first.model.sources.state.getSnapshot().connection).toBe("offline");
  expect((await first.save(muted)).ok).toBe(true);
  expect(first.choice()).toEqual(muted);
  const rows = await first.device.ctx.data.read("demos/connectors");
  expect(rows).toHaveLength(1);
  expect(rows[0]?.value).toEqual(muted);
  expect((await open(rows)).choice()).toEqual(muted);
  expect((await open(rows, "did:zu:second")).choice()).toBeUndefined();
  expect((await open(rows, me, "did:zu:other")).choice()).toBeUndefined();
  first.device.as("did:zu:second", ["coordinator"]);
  await first.device.settle();
  expect(first.choice()).toBeUndefined();
  expect((await first.save({ focus: "personal", topic: "" })).ok).toBe(false);
  first.device.as(me, ["coordinator"]);
  await first.device.settle();
  expect(first.choice()).toEqual(muted);
  first.device.as(me, []);
  await first.device.settle();
  expect(first.choice()).toBeUndefined();
  expect((await first.save({ focus: "personal", topic: "" })).ok).toBe(false);
});

test("a saved event filter survives reload, rejects a stale owner and keeps the prior selection when storage fails", async () => {
  const original = await open();
  const filter = { focus: "discover", topic: "Garden" } as const;
  expect((await original.save(filter)).ok).toBe(true);
  const rows = await original.device.ctx.data.read("demos/connectors");
  const next = await open(rows, me, city, true);
  expect(next.choice()).toEqual(filter);
  expect((await next.save(muted)).ok).toBe(false);
  expect(next.choice()).toEqual(filter);
  const other = await open(rows, "did:zu:second");
  expect((await other.model.commands.configure.run({ eventReminders: { city, me, ...muted } })).ok).toBe(false);
  expect(other.choice()).toBeUndefined();
  const invalid = rows.map(({ key }) => ({ key, value: { focus: "bad", topic: 42 } }));
  expect((await open(invalid)).choice()).toBeUndefined();
});
