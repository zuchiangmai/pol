import { descriptionCid, service, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkedCall, ServiceError, ServiceTable, type Source, type SvcBridge } from "../src/index.ts";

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

function offer(s: Source) {
  return device.use({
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
  await device.use(ServiceTable);
  await device.use({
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

test("personal AI is not used until the person chooses it, even when it is the only source", async () => {
  await offer(source("personal-ai", "local"));
  await device.services.settled();
  expect(log).toEqual([]);
  expect(device.services.list()[0]).toMatchObject({ chosen: undefined, active: undefined });

  device.services.choose("llm", "personal-ai");
  await device.services.settled();
  await vi.waitFor(() => expect(log).toEqual(["up: personal-ai"]));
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
    device.use({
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

const echo = service({
  $type: "svc",
  v: 1,
  name: "echo",
  calls: {
    say: {
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
    },
  },
});

function echoing(answer: ValueMap): SvcBridge & { sent: ValueMap[] } {
  const sent: ValueMap[] = [];
  return {
    name: "echo",
    spec: descriptionCid(echo),
    description: echo,
    sent,
    async call(_call, input) {
      sent.push(input);
      return answer;
    },
  };
}

test("checkedCall passes an input and an output that follow the description", async () => {
  const b = echoing({ text: "hi", extra: 1 });
  expect(await checkedCall("echo", b, "say", { text: "hi" })).toEqual({ text: "hi", extra: 1 });
});

test("checkedCall refuses an input that does not follow args with bad, without sending it", async () => {
  const b = echoing({ text: "hi" });
  await expect(checkedCall("echo", b, "say", { text: 1 })).rejects.toMatchObject({ word: "bad", step: "no", service: "echo", call: "say" });
  expect(b.sent).toEqual([]);
});

test("checkedCall refuses an output that does not follow ret with broken: the source is wrong", async () => {
  const b = echoing({ txt: "hi" });
  const err = await checkedCall("echo", b, "say", { text: "hi" }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ServiceError);
  expect(err).toMatchObject({ word: "broken", step: "bug" });
  expect((err as ServiceError).detail).toMatch(/output.text is missing/);
});

test("checkedCall passes on what a source without its description, or a call it does not describe, answers", async () => {
  expect(await checkedCall("echo", { ...echoing({ any: true }), description: undefined }, "say", { text: 1 })).toEqual({ any: true });
  expect(await checkedCall("echo", echoing({ any: true }), "shout", {})).toEqual({ any: true });
});

test("the table's svc.<name> checks the output of its source", async () => {
  const got: unknown[] = [];
  await device.use({
    name: "offer-echo",
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("echo", { id: "city", kind: "city", label: "city", bridge: echoing({ wrong: true }) });
    },
  });
  await device.services.settled();
  await device.use({
    name: "uses-echo",
    inject: ["svc.echo"],
    async apply(ctx: Context) {
      got.push(
        await (ctx as unknown as { "svc.echo": SvcBridge })["svc.echo"].call("say", { text: "hi" }).catch((e: ServiceError) => e.word),
      );
    },
  });
  await vi.waitFor(() => expect(got).toEqual(["broken"]));
});
