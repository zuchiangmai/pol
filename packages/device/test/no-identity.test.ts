import { Context } from "cordis";
import { expect, test } from "vitest";
import { KeyService, MemoryDb, RecordClient, type RecordError } from "../src/index.ts";
import { STORE } from "./rig.ts";

async function visitor(): Promise<Context> {
  const device = new Context();
  device.on("store/db", () => new MemoryDb());
  await device.plugin(KeyService, { sensitive: [] });
  await device.plugin(RecordClient, STORE);
  return device;
}

async function note(device: Context): Promise<RecordError> {
  let out!: Promise<unknown>;
  await device.intercept("keys", { types: ["note"] }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = ctx.store.write({ type: "note", key: "k", body: { text: "hi" } });
    },
  });
  return out.then(
    () => expect.fail("the write went through"),
    (err: RecordError) => err,
  );
}

test("a visitor's write asks for an identity first, and is refused once they have been asked", async () => {
  const device = await visitor();
  const asked: string[] = [];
  let answer!: () => void;
  device.on("store/no-identity", (type) => {
    asked.push(type);
    return new Promise<void>((resolve) => {
      answer = resolve;
    });
  });
  let ended = false;
  const ending = note(device).then((err) => {
    ended = true;
    return err;
  });
  await expect.poll(() => asked).toEqual(["note"]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ended).toBe(false);
  answer();
  expect(await ending).toMatchObject({ name: "RecordError", word: "auth", message: "No identity is unlocked on this device." });
});

test("with nothing on the page to ask, the write is refused at once, as before", async () => {
  expect(await note(await visitor())).toMatchObject({ name: "RecordError", word: "auth" });
});

test("an asker that fails does not change how the write ends", async () => {
  const device = await visitor();
  device.on("store/no-identity", () => Promise.reject(new Error("no page")));
  expect(await note(device)).toMatchObject({ name: "RecordError", word: "auth" });
});
