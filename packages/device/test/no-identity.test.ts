// A write with no identity on this device is refused (records.ts). Before it is, the plugin that can ask the person
// for an identity (the page's identity row) is asked: a write is where an identity is needed, so a visitor is asked
// then and not before.

import { Context } from "cordis";
import { expect, test } from "vitest";
import { KeyService, MemoryDb, RecordClient, type RecordError } from "../src/index.ts";
import { STORE } from "./rig.ts";

/** A device with its keys service and store, and nobody's identity loaded. */
async function visitor(): Promise<Context> {
  const device = new Context();
  device.on("store/db", () => new MemoryDb());
  await device.plugin(KeyService, { sensitive: [] });
  await device.plugin(RecordClient, STORE);
  return device;
}

/** Writes a note as a plugin of the device, and answers with how the write ended. */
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
  // While the person is being asked, the write waits.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ended).toBe(false);
  answer();
  expect(await ending).toMatchObject({ name: "RecordError", word: "auth", message: "这台设备上还没有打开身份。" });
});

test("with nothing on the page to ask, the write is refused at once, as before", async () => {
  expect(await note(await visitor())).toMatchObject({ name: "RecordError", word: "auth" });
});

test("an asker that fails does not change how the write ends", async () => {
  const device = await visitor();
  device.on("store/no-identity", () => Promise.reject(new Error("no page")));
  expect(await note(device)).toMatchObject({ name: "RecordError", word: "auth" });
});
