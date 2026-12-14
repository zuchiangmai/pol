import { rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverWithKey } from "@pol/app-identity";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/profiles";
import {
  type AuditEntry,
  checkLog,
  createGenesis,
  DidResolver,
  deriveInitialVault,
  deriveRecoveryAgeIdentity,
  operationCid,
  type PlcOperation,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  signOperation,
  submitOperation,
  zuFragment,
} from "@pol/zu";
import { afterAll, beforeAll, expect, test } from "vitest";
import { claimed, claimHandle } from "../src/handle.ts";
import { accountOf } from "../src/recover.ts";
import {
  latestOperation,
  NOT_SAVED,
  type Rotation,
  readRecoveryKey,
  recover,
  recoveryText,
  removeFromDevice,
  removeRefusal,
  typedBack,
} from "../src/recovery.ts";

const rotation: Rotation = { curve: "p256", secret: randomRotationSecret("p256") };

test("the recovery key reads back as it was written, spaces and line breaks aside; anything else is not one", () => {
  const text = recoveryText(rotation);
  expect(text.startsWith("p256:")).toBe(true);
  const back = readRecoveryKey(`  ${text.slice(0, 20)}\n${text.slice(20)} `);
  expect(back?.curve).toBe("p256");
  expect(back?.secret).toEqual(rotation.secret);
  expect(readRecoveryKey("p256:short")).toBeUndefined();
  expect(readRecoveryKey(text.replace("p256", "ed25519"))).toBeUndefined();
  expect(readRecoveryKey("")).toBeUndefined();
});

test("我已保存 takes the whole key, spaces and line breaks ignored; no part of it confirms", () => {
  const text = recoveryText(rotation);
  expect(typedBack(text, rotation)).toBe(true);
  expect(typedBack(`  ${text.slice(0, 20)}\n${text.slice(20)} `, rotation)).toBe(true);
  expect(typedBack(text.slice(-6), rotation)).toBe(false);
  expect(typedBack(text.slice(5), rotation)).toBe(false);
  expect(typedBack(text.slice(0, -1), rotation)).toBe(false);
  expect(typedBack("", rotation)).toBe(false);
  expect(typedBack(recoveryText({ curve: "p256", secret: randomRotationSecret("p256") }), rotation)).toBe(false);
});

test("removing an account from this device never asks for a saved recovery key, warns while unsaved, and allows forced discard", async () => {
  let forgotten = 0;
  const forget = async () => {
    forgotten++;
  };
  expect(removeRefusal({ rotation })).toBe("本机未保存恢复密钥，请勿从本机退出");
  expect(NOT_SAVED).toBe("The recovery key isn’t saved on this device. Don’t sign out of this device.");
  expect(await removeFromDevice({ rotation }, forget)).toBe("本机未保存恢复密钥，请勿从本机退出");
  expect(forgotten).toBe(0);
  expect(await removeFromDevice({ rotation }, forget, true)).toBeUndefined();
  expect(forgotten).toBe(1);
  expect(removeRefusal({})).toBeUndefined();
  expect(await removeFromDevice({}, forget)).toBeUndefined();
  expect(forgotten).toBe(2);
  expect(removeRefusal({ rotation, saved: 1000 })).toBeUndefined();
  expect(await removeFromDevice({ rotation, saved: 1000 }, forget)).toBeUndefined();
  expect(forgotten).toBe(3);
});

const apps: App[] = [];
let directory = "";
const file = join(tmpdir(), `pol-web-recover-${process.pid}.jsonl`);

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

beforeAll(async () => {
  const port = await freePort();
  directory = `http://127.0.0.1:${port}`;
  const off = ["http", "did", "auth", "records", "sync", "blobs", "cities", "svc", "garden"];
  apps.push(
    await boot(profiles.dev, [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "config", id: "devdir", config: { port, hostname: "127.0.0.1", file } },
          ...off.map((id) => ({ op: "disabled" as const, id, disabled: true })),
        ],
      },
    ]),
  );
});
afterAll(async () => {
  for (const app of apps.reverse()) await app.dispose();
  rmSync(file, { force: true });
});

const env = {
  log: async (did: string) => (await (await fetch(`${directory}/${did}/log/audit`)).json()) as AuditEntry[],
  submit: (did: string, op: PlcOperation) => submitOperation(directory, did, op),
};

test("with the recovery key a new device appends its own key while keeping existing device keys", async () => {
  const first = randomSecretKey();
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotation.secret), zuKeys: [secretKeySigner(first).pub] });
  await submitOperation(directory, did, op);

  const fresh = randomSecretKey();
  const held = await recover(did, readRecoveryKey(recoveryText(rotation)) as Rotation, { ...env, newSecret: () => fresh });
  expect(held).toEqual({
    did,
    secret: fresh,
    vault: await deriveInitialVault(did, rotation.secret),
    recoveryAge: deriveRecoveryAgeIdentity(did, rotation.secret),
  });
  expect(held.rotation).toBeUndefined();

  const resolver = new DidResolver({ directory, refreshMs: 0, ttlMs: 0 });
  expect(await resolver.isCurrentKey(did, secretKeySigner(first).pub)).toBe(true);
  expect(await resolver.isCurrentKey(did, secretKeySigner(fresh).pub)).toBe(true);

  const third = randomSecretKey();
  await recover(did, rotation, { ...env, newSecret: () => third });
  expect(await resolver.isCurrentKey(did, secretKeySigner(first).pub)).toBe(true);
  expect(await resolver.isCurrentKey(did, secretKeySigner(fresh).pub)).toBe(true);
  expect(await resolver.isCurrentKey(did, secretKeySigner(third).pub)).toBe(true);
});

const recoveryPaths = [
  { client: "browser", run: recover },
  { client: "headless", run: recoverWithKey },
];

test.each(recoveryPaths)("$client recovery adds a signer without dropping earlier methods on an expanded directory", async ({ run }) => {
  for (const size of [10, 16, 32]) {
    const { did, op } = await createGenesis({
      rotation: rotationKey("p256", rotation.secret),
      zuKeys: Array.from({ length: size }, () => secretKeySigner(randomSecretKey()).pub),
      handles: ["name.one.test"],
      services: { c0: { type: "exchange", endpoint: "did:zu:ewvi7nxzyoun6zhxrhs64oiz" } },
    });
    await submitOperation(directory, did, op);
    const next = randomSecretKey();
    const request = { ...env, newSecret: () => next };
    await run(did, rotation, request);
    await run(did, rotation, request);
    const history = await env.log(did);
    expect(history).toHaveLength(2);
    expect(checkLog(did, history).ok).toBe(true);
    const latest = latestOperation(history);
    expect(latest.verificationMethods).toEqual({
      ...op.verificationMethods,
      [zuFragment(publicKeyOf(next))]: `did:key:${secretKeySigner(next).pub}`,
    });
    expect(latest.alsoKnownAs).toEqual(op.alsoKnownAs);
    expect(latest.services).toEqual(op.services);
    expect(latest.rotationKeys).toEqual(op.rotationKeys);
  }
});

test.each(recoveryPaths)("$client recovery never retries a rejected addition with fewer keys", async ({ run }) => {
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", rotation.secret),
    zuKeys: Array.from({ length: 10 }, () => secretKeySigner(randomSecretKey()).pub),
  });
  await submitOperation(directory, did, op);
  const attempts: PlcOperation[] = [];
  await expect(
    run(did, rotation, {
      log: env.log,
      async submit(target, update) {
        attempts.push(update);
        if (Object.keys(update.verificationMethods).length > 10) throw new Error("directory limit");
        await env.submit(target, update);
      },
    }),
  ).rejects.toThrow("directory limit");
  expect(attempts).toHaveLength(1);
  expect(attempts[0]?.verificationMethods).toMatchObject(op.verificationMethods);
  expect(await env.log(did)).toHaveLength(1);
});

async function withMethods(methods: Record<string, string>, fresh: Uint8Array) {
  const signer = rotationKey("p256", rotation.secret);
  const { did, op } = await createGenesis({ rotation: signer, zuKeys: [secretKeySigner(randomSecretKey()).pub] });
  const latest = await signOperation({ ...op, verificationMethods: methods, prev: operationCid(op) }, signer);
  const operations = [op, latest];
  const request = {
    log: async () =>
      operations.map((operation, i) => ({
        did,
        operation,
        cid: operationCid(operation),
        nullified: false,
        createdAt: new Date(1000 + i).toISOString(),
      })),
    async submit(_did: string, update: PlcOperation) {
      operations.push(update);
    },
    newSecret: () => fresh,
  };
  return { did, operations, request };
}

test.each(recoveryPaths)("$client recovery keeps legacy and non-Zu entries, even with the same public key", async ({ run }) => {
  const next = randomSecretKey();
  const value = `did:key:${secretKeySigner(next).pub}`;
  const methods = { other: value, zu: `did:key:${secretKeySigner(randomSecretKey()).pub}` };
  const { did, operations, request } = await withMethods(methods, next);
  await run(did, rotation, request);
  expect(operations[2]?.verificationMethods).toEqual({ ...methods, [zuFragment(publicKeyOf(next))]: value });
  expect(checkLog(did, await request.log()).ok).toBe(true);
});

test.each(recoveryPaths)("$client recovery accepts an existing legacy Zu signer without changing the log", async ({ run }) => {
  const next = randomSecretKey();
  const { did, operations, request } = await withMethods({ zu: `did:key:${secretKeySigner(next).pub}` }, next);
  await run(did, rotation, request);
  expect(operations).toHaveLength(2);
});

test.each(recoveryPaths)("$client recovery stops before submission when a name is taken", async ({ run }) => {
  const next = randomSecretKey();
  const name = zuFragment(publicKeyOf(next));
  const { did, operations, request } = await withMethods({ [name]: `did:key:${secretKeySigner(randomSecretKey()).pub}` }, next);
  await expect(run(did, rotation, request)).rejects.toThrow(name);
  expect(operations).toHaveLength(2);
});

test("a key that is not the identity's recovery key changes nothing", async () => {
  const mine = randomSecretKey();
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotation.secret), zuKeys: [secretKeySigner(mine).pub] });
  await submitOperation(directory, did, op);
  const other: Rotation = { curve: "p256", secret: randomRotationSecret("p256") };
  await expect(recover(did, other, env)).rejects.toThrow("恢复密钥不匹配");
  const resolver = new DidResolver({ directory, refreshMs: 0, ttlMs: 0 });
  expect(await resolver.isCurrentKey(did, secretKeySigner(mine).pub)).toBe(true);
});

test("the handle this city issued is claimed first in the DID document by the device that keeps the key, again after a new name", async () => {
  const mine = randomSecretKey();
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", rotation.secret),
    zuKeys: [secretKeySigner(mine).pub],
    handles: ["lin.other.test"],
  });
  await submitOperation(directory, did, op);
  let handle: string | undefined = "lin.city.test";
  const held = { did, secret: mine, rotation };
  const claim = (keep = held as typeof held | { did: string; secret: Uint8Array }) =>
    claimHandle({ ...env, load: async () => keep, handle: async () => handle });
  const handles = async (): Promise<readonly string[]> =>
    (await new DidResolver({ directory, refreshMs: 0, ttlMs: 0 }).identity(did)).handles;

  expect(await claim({ did, secret: mine })).toBe("no-key");
  expect(await claim()).toBe("claimed");
  expect(await handles()).toEqual(["lin.city.test", "lin.other.test"]);
  expect(await claim()).toBe("same");
  handle = "lin2.city.test";
  expect(await claim()).toBe("claimed");
  expect(await handles()).toEqual(["lin2.city.test", "lin.other.test"]);
  handle = undefined;
  expect(await claim()).toBe("none");
  expect(claimed(["zu://a.city.test", "at://x.test", "zu://b.other.test"], "c.city.test")).toEqual([
    "zu://c.city.test",
    "at://x.test",
    "zu://b.other.test",
  ]);
});

test("a handle the resolver already reads as the primary one is the same, with no read of the whole log", async () => {
  const mine = randomSecretKey();
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotation.secret), zuKeys: [secretKeySigner(mine).pub] });
  await submitOperation(directory, did, op);
  const held = { did, secret: mine, rotation };
  let logs = 0;
  const counted = {
    ...env,
    log: (d: string) => {
      logs += 1;
      return env.log(d);
    },
  };
  const resolver = new DidResolver({ directory, refreshMs: 0 });
  const primary = async (d: string) => (await resolver.identity(d)).handles[0];
  const claim = () => claimHandle({ ...counted, load: async () => held, handle: async () => "lin.city.test", primary });
  expect(await claim()).toBe("claimed");
  expect(logs).toBe(1);
  expect(await primary(did)).toBeUndefined();
  const later = new DidResolver({ directory, refreshMs: 0 });
  expect(
    await claimHandle({
      ...counted,
      load: async () => held,
      handle: async () => "lin.city.test",
      primary: async (d) => (await later.identity(d)).handles[0],
    }),
  ).toBe("same");
  expect(logs).toBe(1);
});

test("用恢复密钥登录 reads the account as the password manager filed it, a handle, a name, a zu:// or an @ before it", () => {
  const did = "did:zu:bc57kuynij5us2z5llvflxqm";
  expect(accountOf(`lin.city.test · ${did}`)).toBe(did);
  expect(accountOf(`lin · ${did}`)).toBe(did);
  expect(accountOf(did)).toBe(did);
  expect(accountOf(" zu://Lin.City.Test ")).toBe("lin.city.test");
  expect(accountOf("@Lin")).toBe("lin");
  expect(accountOf("lin")).toBe("lin");
});

test("retrying recovery after a dropped directory response reuses the pending device key without appending ghost keys or evicting existing devices", async () => {
  const { recoverModel } = await import("../src/recover.ts");
  const initialSecrets = Array.from({ length: 10 }, () => randomSecretKey());
  const initialPubs = initialSecrets.map((s) => secretKeySigner(s).pub);
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", rotation.secret),
    zuKeys: initialPubs,
  });
  await submitOperation(directory, did, op);

  let submits = 0;
  let kept: { did: string; secret: Uint8Array } | undefined;
  const model = recoverModel({
    log: env.log,
    submit: async (targetDid, nextOp) => {
      submits += 1;
      await env.submit(targetDid, nextOp);
      if (submits === 1) throw new TypeError("response dropped after directory accepted update");
    },
    resolveName: async () => did,
    keep: async (held) => {
      kept = held;
    },
  });

  const keyText = recoveryText(rotation);
  await expect(model.recover("vis01", keyText)).rejects.toThrow("response dropped");
  expect(kept).toBeUndefined();

  await model.recover("vis01", keyText);
  expect(kept?.did).toBe(did);
  expect(submits).toBe(1);

  const resolver = new DidResolver({ directory, refreshMs: 0, ttlMs: 0 });
  for (const pub of initialPubs) {
    expect(await resolver.isCurrentKey(did, pub)).toBe(true);
  }
  expect(await resolver.isCurrentKey(did, secretKeySigner((kept as { secret: Uint8Array }).secret).pub)).toBe(true);
});
