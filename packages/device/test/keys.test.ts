import { guarded, SandboxError } from "@pol/boot/sandbox";
import {
  bodyCid,
  checkSignature,
  checkStatement,
  fromHex,
  NonceStore,
  type RecordInput,
  readAuthorization,
  STATEMENT_WINDOW_MS,
  secretKeySigner,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ClockService, type Confirmer, type ConfirmRequest, KeyError, KeyService, LinkService } from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));

function note(type = "app.minutes.note", by = DID): RecordInput {
  return { by, type, key: "k1", at: 1794528000000, body: bodyCid({ text: "hi" }) };
}

let device: Context;

beforeEach(async () => {
  device = new Context();
  await device.use(KeyService, { sensitive: ["zu.pass"] });
  device.keys.load({ did: DID, signer });
});

afterEach(async () => {
  await device.fiber.dispose();
});

async function asApp(name: string, types: readonly string[] | undefined, body: (ctx: Context) => Promise<unknown>): Promise<unknown> {
  let out: Promise<unknown> = Promise.resolve();
  const row = types === undefined ? device : device.intercept("keys", { types });
  await row.use(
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
  await device.use(Dialog);
  expect(await asApp("passes", ["zu.pass"], (ctx) => ctx.keys.sign(note("zu.pass")))).toMatchObject({ type: "zu.pass" });
  expect(asked).toEqual(["passes zu.pass"]);
});

function dialog(asked: ConfirmRequest[]): new (ctx: Context) => Service {
  return class Dialog extends Service implements Confirmer {
    constructor(ctx: Context) {
      super(ctx, "confirm");
    }
    async confirm(request: ConfirmRequest): Promise<boolean> {
      asked.push(request);
      return true;
    }
  };
}

function pass(body: { to: string }): RecordInput {
  return { by: DID, type: "zu.pass", key: "p1", at: 1794528000000, body: bodyCid(body) };
}

test("the dialog's words come from the type's form and the body being signed, whoever asks", async () => {
  const asked: ConfirmRequest[] = [];
  await device.use(dialog(asked));
  const owner = device.use({
    name: "passes",
    inject: ["keys"],
    apply(ctx: Context) {
      ctx.keys.describe("zu.pass", (record, body) => ({
        title: `发通行证给${String(body?.to)}`,
        rows: [["路径", record.key]],
        yes: "签名并发出",
      }));
    },
  });
  await owner;

  const body = { to: "alice" };
  expect(await asApp("other", ["zu.pass"], (ctx) => ctx.keys.sign(pass(body), body))).toMatchObject({ type: "zu.pass" });
  expect(asked).toMatchObject([{ plugin: "other", prompt: { title: "发通行证给alice", rows: [["路径", "p1"]], yes: "签名并发出" } }]);

  await owner.dispose();
  await asApp("other", ["zu.pass"], (ctx) => ctx.keys.sign(pass(body), body));
  expect(asked[1]?.prompt).toBeUndefined();
});

test("a body that is not the one the record names is refused before anyone is asked", async () => {
  const asked: ConfirmRequest[] = [];
  await device.use(dialog(asked));
  const out = await asApp("other", ["zu.pass"], (ctx) => ctx.keys.sign(pass({ to: "mallory" }), { to: "alice" }));
  expect(out).toMatchObject({ name: "KeyError", message: "other gave a body that is not the one its zu.pass record names" });
  expect(asked).toEqual([]);
  expect(device.keys.signed()).toEqual([]);
});

test("a type has one form, and a form that cannot read the record refuses the signature", async () => {
  const asked: ConfirmRequest[] = [];
  await device.use(dialog(asked));
  const form = (_record: RecordInput, body: { to?: unknown } | undefined) => {
    if (typeof body?.to !== "string") throw new Error("no one to give it to");
    return { title: body.to, rows: [], yes: "签" };
  };
  let second: unknown;
  await device.use({
    name: "passes",
    inject: ["keys"],
    apply(ctx: Context) {
      ctx.keys.describe("zu.pass", form);
      try {
        ctx.keys.describe("zu.pass", form);
      } catch (err) {
        second = err;
      }
    },
  });
  expect(second).toMatchObject({ name: "KeyError", message: "passes describes zu.pass, which passes describes already" });

  const out = await asApp("other", ["zu.pass"], (ctx) => ctx.keys.sign(pass({ to: "alice" })));
  expect(out).toMatchObject({ name: "KeyError", message: "passes could not say what this zu.pass record is: no one to give it to" });
  expect(asked).toEqual([]);
});

test("an app cannot load another signer, read the log, or say how a type reads", async () => {
  const mine = () => ({ title: "保存笔记", rows: [], yes: "好" });
  expect(await asApp("minutes", ["zu.pass"], async (ctx) => ctx.keys.describe("zu.pass", mine))).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["app.minutes.note"], async (ctx) => ctx.keys.load({ did: DID, signer }))).toBeInstanceOf(SandboxError);
  expect(await asApp("minutes", ["app.minutes.note"], async (ctx) => ctx.keys.signed())).toBeInstanceOf(SandboxError);
});

test("KeyService never stores identity or signer as inspectable fields and seals its vault closure", async () => {
  for (const prop of Object.getOwnPropertyNames(device.keys)) {
    const val = Reflect.get(device.keys, prop);
    expect(val).not.toBe(signer);
    if (val !== null && typeof val === "object") {
      expect("signer" in val).toBe(false);
    }
  }
  const openVault = Reflect.get(device.keys, "openVault") as ((lock: symbol) => unknown) | undefined;
  expect(() => openVault?.(Symbol("forged"))).toThrow(KeyError);

  const probe = await asApp("zero", undefined, async (ctx) => ({
    proto: Reflect.getPrototypeOf(ctx.keys),
    keys: Reflect.ownKeys(ctx.keys),
    desc: Reflect.getOwnPropertyDescriptor(ctx.keys, "identity"),
  }));
  expect(probe).toEqual({ proto: null, keys: [], desc: undefined });
});

test("unload clears the active identity, emits keys/unloaded, refuses signing, and is hidden from sandboxed apps", async () => {
  expect(await asApp("minutes", ["app.minutes.note"], async (ctx) => ctx.keys.unload())).toBeInstanceOf(SandboxError);

  const unloaded: string[] = [];
  device.on("keys/unloaded", (did) => unloaded.push(did));

  expect(device.keys.did()).toBe(DID);
  expect(device.keys.pub()).toBe(signer.pub);

  device.keys.unload();
  device.keys.unload();

  expect(unloaded).toEqual([DID]);
  expect(device.keys.did()).toBeUndefined();
  expect(device.keys.pub()).toBeUndefined();

  const out = await asApp("minutes", ["app.minutes.note"], (ctx) => ctx.keys.sign(note()));
  expect(out).toMatchObject({ name: "KeyError", message: "the keys are locked" });
});

test("authorize uses link.hostNow() for matching host origins and falls back to wallClockNow without leaking skew or virtual clock", async () => {
  await device.use(ClockService);
  const pinnedDeviceMs = 1_700_000_000_000;
  device.clock.advanceTo(pinnedDeviceMs);
  await device.use(LinkService, {
    origin: "http://host.test",
    deadlineMs: 400,
    downAfterMs: 30,
    retryBaseMs: 5,
    retryMaxMs: 20,
    probe: "/.well-known/zu-svc",
  });

  const wallBefore = Date.now();
  const beforeHostDate = readAuthorization((await device.keys.authorize("http://host.test/.well-known/zu-diff")) ?? null);
  expect(Math.abs(Number(beforeHostDate?.at) - wallBefore)).toBeLessThan(2_000);

  const hostNowMs = Date.now() + STATEMENT_WINDOW_MS * 4;
  device.on("link/fetch", async () => new Response("{}", { status: 200, headers: { date: new Date(hostNowMs).toUTCString() } }));
  await device.link.request("/.well-known/pol-city");
  expect(device.link.hostNow()).toBeDefined();

  const hostToken = await device.keys.authorize("http://host.test:80/.well-known/zu-diff");
  const hostStatement = readAuthorization(hostToken ?? null);
  expect(hostStatement).toBeDefined();
  if (!hostStatement) throw new Error("missing statement");
  const checked = await checkStatement(hostStatement, {
    origins: ["http://host.test"],
    isCurrentKey: (by, pub) => by === DID && pub === signer.pub,
    nonces: new NonceStore(),
    now: hostNowMs,
  });
  expect(checked).toEqual({ ok: true, by: DID });

  const wallAfter = Date.now();
  const otherToken = await device.keys.authorize("http://other.test/.well-known/zu-diff");
  const otherStatement = readAuthorization(otherToken ?? null);
  expect(Math.abs(Number(otherStatement?.at) - wallAfter)).toBeLessThan(2_000);
});
