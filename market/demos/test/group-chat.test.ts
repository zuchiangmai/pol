import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import * as app from "../src/index.ts";
import { editedBindings, namedRecipients } from "../src/mention-bindings.ts";
import type { DemosModel } from "../src/model.ts";

const city = "did:zu:city",
  me = "did:zu:me";
const two = ["writer", "reviewer"];
const six = [...two, "reader", "translator", "chair", "member"];
async function setup(result: (bot: string) => Promise<string | string[]>) {
  const starts: ValueMap[] = [];
  const stops: string[] = [];
  const device = start(app, {
    city,
    me,
    roles: ["coordinator"],
    services: {
      agent: async (method, input): Promise<ValueMap> => {
        if (method === "start") {
          starts.push(input);
          return { job: String(starts.length), owner: me, bot: String(input.bot), state: "running" };
        }
        if (method === "stop") {
          stops.push(String(input.job));
          return { job: String(input.job), state: "stopped" };
        }
        if (method === "get") {
          const bot = String(starts[Number(input.job) - 1]?.bot);
          const request = JSON.parse(String(starts[Number(input.job) - 1]?.ask));
          const reply = await result(bot);
          const texts = Array.isArray(reply) ? reply : [reply];
          const order = request.targets.length ? request.targets : texts.map((_, i) => two[i % 2]);
          const events = texts.map((text, index) => ({
            seq: index + 1,
            at: 1,
            kind: "delegation",
            data: JSON.stringify({
              peerAnswer: {
                bot: order[index],
                name: order[index],
                index,
                status: "completed",
                result: text,
                next: order[index + 1],
                limit: !request.targets.length && index === 5,
              },
            }),
          }));
          return {
            job: String(input.job),
            owner: me,
            bot,
            state: "done",
            text: texts.at(-1) ?? "",
            steps: texts.length,
            tokens: 10,
            events,
          };
        }
        return method === "state" ? { key: "ok" } : { jobs: [], bots: [], routines: [], memories: [] };
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  for (const name of six) expect((await model.commands.saveBot.run({ name, id: name })).ok).toBe(true);
  const change = model.groupChat;
  if (!change) throw Error();
  const view = () => model.sources.state.getSnapshot().groups?.[0];
  const create = async (members = two) => {
    const id = await change({ type: "save", members, title: "Team" });
    if (!id) throw Error("Missing group");
    return id;
  };
  const done = async () => vi.waitFor(() => expect(view()?.status).toBe("ready"));
  return { device, view, starts, stops, create, change, done };
}

test("only 2–6 distinct personal members, no calls for editing, one call per mention at both sizes", async () => {
  const { starts, change, create, view, device, done } = await setup(async () => "Only one");
  for (const members of [[], ["writer"], ["writer", "writer"], [...six, "pol"], ["writer", "absent"]])
    expect(await change({ type: "save", title: "Invalid", members })).toBeUndefined();
  for (const members of [two, six]) {
    const id = await create(members);
    const n = starts.length;
    expect(await change({ type: "send", id, text: "@unknown Hello" })).toBeUndefined();
    expect(starts).toHaveLength(n);
    await change({ type: "send", id, text: "@reviewer Hello" });
    await done();
    expect(starts).toHaveLength(n + 1);
    expect(starts.at(-1)).toMatchObject({ owner: me, bot: "reviewer", continueBot: false, plugins: [] });
    expect(view()?.messages.at(-1)?.text).toBe("Only one");
  }
  device.as("did:zu:other", ["coordinator"]);
  await device.settle();
  expect(view()).toBeUndefined();
  device.as(me, ["coordinator"]);
  await device.settle();
  expect(view()?.messages).toHaveLength(2);
});

test("typed mentions preserve Chinese prose, reject ambiguous names and skip mail, links and code", () => {
  const members = [
    { id: "r", name: "Reader" },
    { id: "one", name: "阿" },
    { id: "two", name: "阿青" },
    { id: "three", name: "Reader Pro" },
  ];
  expect(namedRecipients("请＠Reader看下，@阿青 一起", members)).toEqual(["r", "two"]);
  expect(namedRecipients("请@Reader Pro 看下", members)).toEqual(["three"]);
  expect(namedRecipients("hi@Reader https://example.test/@Reader `@Reader`", members)).toEqual([]);
  expect(namedRecipients("@阿青 ", [...members, { id: "duplicate", name: "阿青" }])).toBeUndefined();
  expect(namedRecipients("@阿青山", members)).toBeUndefined();
  const token = { id: "r", kind: "bot" as const, name: "Reader", start: 1, end: 8 };
  expect(editedBindings("请@Reader ", "请@Reader看看", [token])).toEqual([token]);
  expect(editedBindings("请@Reader ", "请@Readers", [token])).toEqual([]);
  expect(editedBindings("@阿 ", "@阿青", [{ ...token, name: "阿", start: 0, end: 2 }])).toEqual([]);
});

test("explicit members reply once in order and cannot delegate to unselected members", async () => {
  const { change, create, view, starts, done } = await setup(async () => ["reviewer replied", "writer replied"]);
  const id = await create(six);
  expect(await change({ type: "send", id, text: "Check", target: ["reviewer", "missing"] })).toBeUndefined();
  expect(starts).toHaveLength(0);
  expect(await change({ type: "send", id, text: "Check", target: ["reviewer", "writer", "reviewer"] })).toBe(id);
  await done();
  expect(starts).toHaveLength(1);
  expect(JSON.parse(String(starts[0]?.ask)).targets).toEqual(["reviewer", "writer"]);
  expect(view()?.messages.map((m) => m.author)).toEqual(["", "reviewer", "writer"]);
  expect(starts.every((s) => !s.continueBot)).toBe(true);
  expect(view()?.messages.at(-1)?.text).toBe("writer replied");
});

test("a stop during the first named reply cancels the rest", async () => {
  let release!: (reply: string) => void;
  const { change, create, view, starts, stops } = await setup(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const id = await create();
  await change({ id, type: "send", text: "Check", target: two });
  await vi.waitFor(() => expect(release).toBeDefined());
  await change({ id, type: "stop" });
  release("Late");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(stops).toEqual(["1"]);
  expect(starts).toHaveLength(1);
  expect(view()?.status).toBe("stopped");
  expect(view()?.messages).toHaveLength(1);
});

test("membership changes bound history, replies and attachments; other groups stay separate", async () => {
  const { change, starts, create, view, done } = await setup(async () => "Ready");
  const id = await create();
  await change({
    type: "send",
    id,
    text: "Secret",
    target: "writer",
    file: { name: "secret.txt", text: "Private material", mime: "text/plain" },
  });
  await done();
  const reply = view()?.messages[0]?.id ?? "";
  expect(starts.at(-1)?.attachments).toHaveLength(1);
  await change({ type: "save", id, title: "Team", members: ["reviewer", "reader"] });
  expect(await change({ id, type: "send", text: "Hello", target: "writer" })).toBeUndefined();
  await change({ id, type: "send", text: "Hello", target: "reader", reply });
  await done();
  expect(JSON.stringify(starts.at(-1))).not.toMatch(/Secret|secret.txt|Private material/);
  await change({ id: await create(), type: "send", text: "Welcome", target: "reviewer" });
  await done();
  expect(JSON.stringify(starts.at(-1))).not.toMatch(/Secret|secret.txt|Private material|Hello/);
});

test("six replies bound even a cycle; continue starts a fresh round", async () => {
  let looping = true;
  const { change, create, view, starts, done } = await setup(async () => (looping ? Array.from({ length: 6 }, () => "Work") : "Final"));
  const id = await create();
  await change({ id, type: "send", text: "Discuss" });
  await vi.waitFor(() => expect(view()?.status).toBe("limit"));
  expect(starts).toHaveLength(1);
  expect(
    view()
      ?.messages.slice(1)
      .map((m) => m.author),
  ).toEqual([...two, ...two, ...two]);
  looping = false;
  await change({ id, type: "continue" });
  await done();
  expect(starts).toHaveLength(2);
  expect(view()?.messages.at(-1)?.text).toBe("Final");
});

test.each(["stop", "correct", "remove"])("%s invalidates late replies and further assignments", async (mode) => {
  let release: (v: string) => void = () => {};
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  let waiting = true;
  const { change, create, starts, view, stops, done } = await setup(async () => (waiting ? pending : "Updated"));
  const id = await create();
  await change({ id, type: "send", text: "Discuss" });
  await vi.waitFor(() => expect(view()?.job).toBe("1"));
  waiting = false;
  if (mode === "stop") await change({ id, type: "stop" });
  else if (mode === "remove") await change({ id, type: "save", title: "Team", members: ["reviewer", "reader"] });
  else {
    await change({ id, type: "send", text: "Correct it" });
    await done();
  }
  release("Late\nNEXT: reviewer");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(stops).toEqual(["1"]);
  expect(starts).toHaveLength(mode === "correct" ? 2 : 1);
  expect(view()?.messages.at(-1)?.text).toBe(mode === "correct" ? "Updated" : "Discuss");
});

test("a mentioned group request addresses only named peers in order and keeps the first answer available to the next", async () => {
  const { starts, change, create, view, done } = await setup(async () => ["Check the seats.", "Updated invitation."]);
  const id = await create(six);
  await change({ type: "send", id, text: "请让 @reviewer 和 @writer 分别检查座位并修改邀请函" });
  await done();
  expect(starts).toHaveLength(1);
  expect(JSON.parse(String(starts[0]?.ask)).targets).toEqual(["reviewer", "writer"]);
  expect(view()?.messages[1]?.text).toBe("Check the seats.");
  expect(view()?.messages.map((m) => m.author)).toEqual(["", "reviewer", "writer"]);
  expect(starts.every((turn) => Array.isArray(turn.plugins) && turn.plugins.length === 0)).toBe(true);
});
