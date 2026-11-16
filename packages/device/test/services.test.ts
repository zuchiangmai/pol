// The service table: where `svc.<name>` comes from, and what happens to the
// plugins that use it when the source changes or goes away.

import { descriptionCid } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ServiceTable, type Source, type SvcBridge } from "../src/index.ts";

function source(id: string, kind: Source["kind"]): Source {
  const bridge: SvcBridge = {
    name: "llm",
    spec: descriptionCid({ $type: "svc", v: 1, name: "llm", calls: { chat: {} } }),
    description: undefined,
    async call() {
      return { by: id };
    },
  };
  return { id, kind, label: id, bridge };
}

let device: Context;
let log: string[];

/** A plugin that offers a source for llm while it is loaded. */
function offer(s: Source) {
  return device.plugin({
    name: `offer-${s.id}`,
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("llm", s);
    },
  });
}

beforeEach(async () => {
  log = [];
  device = new Context();
  await device.plugin(ServiceTable);
  await device.plugin({
    name: "minutes",
    inject: ["svc.llm"],
    async apply(ctx: Context) {
      const out = await (ctx.get("svc.llm") as SvcBridge).call("chat", {});
      log.push(`up: ${out.by}`);
      ctx.effect(() => () => log.push("down"));
    },
  });
});

afterEach(async () => {
  await device.fiber.dispose();
});

test("without a choice, a sole source is used, and the city's wins once it is there", async () => {
  await offer(source("local", "local"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: local"]));

  await offer(source("city", "city"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: local", "down", "up: city"]));
});

test("choosing another source restarts the plugins that use the service", async () => {
  await offer(source("city", "city"));
  await offer(source("ollama", "local"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city"]));

  device.services.choose("llm", "ollama");
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city", "down", "up: ollama"]));
  expect(device.services.list()).toEqual([
    {
      name: "llm",
      sources: [
        { id: "city", kind: "city", label: "city" },
        { id: "ollama", kind: "local", label: "ollama" },
      ],
      chosen: "ollama",
      active: "ollama",
    },
  ]);
});

test("with two sources and none from the city, the service stops until the person chooses", async () => {
  await offer(source("ollama", "local"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: ollama"]));

  await offer(source("notes-app", "app"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: ollama", "down"]));
  expect(device.services.list()[0]?.active).toBeUndefined();

  device.services.choose("llm", "notes-app");
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: ollama", "down", "up: notes-app"]));
});

test("a chosen source that goes away is not replaced; the service starts again when it comes back", async () => {
  await offer(source("city", "city"));
  const local = offer(source("ollama", "local"));
  await local;
  device.services.choose("llm", "ollama");
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city", "down", "up: ollama"]));

  await local.dispose();
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city", "down", "up: ollama", "down"]));
  expect(device.services.list()[0]).toMatchObject({ chosen: "ollama", active: undefined });

  await offer(source("ollama", "local"));
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city", "down", "up: ollama", "down", "up: ollama"]));
});

test("withdrawing the last source stops the plugins that use the service", async () => {
  const city = offer(source("city", "city"));
  await city;
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city"]));

  await city.dispose();
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: city", "down"]));
  expect(device.services.list()).toEqual([]);
});

test("one source cannot offer the same service twice", async () => {
  const s = source("city", "city");
  await offer(s);
  const again = Promise.resolve().then(() =>
    device.plugin({
      name: "again",
      inject: ["services"],
      apply(ctx: Context) {
        ctx.services.offer("llm", s);
      },
    }),
  );
  await expect(again).rejects.toThrow(/source city already offers llm/);
  expect(device.services.list()[0]?.sources).toHaveLength(1);
});
