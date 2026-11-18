// The signing service: each signature is decided per calling plugin, from the
// grant on its row (intercept.keys.types), and sensitive types need the
// person's yes. Plugins reach it only through the app facade.

import { guarded, SandboxError } from "@pol/boot/sandbox";
import { bodyCid, checkSignature, fromHex, type RecordInput, secretKeySigner } from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { type Confirmer, KeyError, KeyService } from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));

function note(type = "app.minutes.note", by = DID): RecordInput {
  return { by, type, key: "k1", at: 1794528000000, body: bodyCid({ text: "hi" }) };
}

let device: Context;

beforeEach(async () => {
  device = new Context();
  await device.plugin(KeyService, { sensitive: ["zu.pass"] });
  device.keys.load({ did: DID, signer });
});

afterEach(async () => {
  await device.fiber.dispose();
});

/** Runs `body` as an app plugin `name` whose row grants it `types`; returns its result or its error. */
async function asApp(name: string, types: readonly string[] | undefined, body: (ctx: Context) => Promise<unknown>): Promise<unknown> {
  let out: Promise<unknown> = Promise.resolve();
  const row = types === undefined ? device : device.intercept("keys", { types });
  await row.plugin(
    guarded(
      {
        inject: ["keys"],
        apply: (ctx: Context) => {
          out = body(ctx);
        },
      },
      name,
    ),
  );
  return out.catch((err: unknown) => err);
}

test("a plugin signs the types its row grants, and the kernel logs who signed what", async () => {
  const header = await asApp("minutes", ["app.minutes.note"], (ctx) => ctx.keys.sign(note()));
  expect(header).toMatchObject({ by: DID, type: "app.minutes.note", pub: signer.pub });
  expect(checkSignature(header as Record<string, never>, signer.pub)).toBe(true);
  expect(device.keys.signed()).toMatchObject([{ plugin: "minutes", type: "app.minutes.note", key: "k1" }]);
});

test("a type the row does not grant, or no grant at all, is refused in the operation", async () => {
  expect(await asApp("minutes", ["app.minutes.note"], (ctx) => ctx.keys.sign(note("app.health.heart")))).toBeInstanceOf(KeyError);
  expect(await asApp("other", undefined, (ctx) => ctx.keys.sign(note()))).toBeInstanceOf(KeyError);
  expect(device.keys.signed()).toEqual([]);
});

test("a record for someone else is refused", async () => {
  const out = await asApp("minutes", ["app.minutes.note"], (ctx) =>
    ctx.keys.sign(note("app.minutes.note", "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa")),
  );
  expect(out).toBeInstanceOf(KeyError);
});

test("a sensitive type needs the person's yes; with no dialog at all, the answer is no", async () => {
  expect(await asApp("passes", ["zu.pass"], (ctx) => ctx.keys.sign(note("zu.pass")))).toBeInstanceOf(KeyError);

  const asked: string[] = [];
  class Dialog extends Service implements Confirmer {
    constructor(ctx: Context) {
      super(ctx, "confirm");
    }
    async confirm(request: { plugin: string; record: RecordInput }): Promise<boolean> {
      asked.push(`${request.plugin} ${request.record.type}`);
      return true;
    }
  }
  await device.plugin(Dialog);
  expect(await asApp("passes", ["zu.pass"], (ctx) => ctx.keys.sign(note("zu.pass")))).toMatchObject({ type: "zu.pass" });
  expect(asked).toEqual(["passes zu.pass"]);
});

test("an app cannot load another signer or read the log", async () => {
  expect(await asApp("minutes", ["app.minutes.note"], async (ctx) => ctx.keys.load({ did: DID, signer }))).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["app.minutes.note"], async (ctx) => ctx.keys.signed())).toBeInstanceOf(SandboxError);
});
