// @vitest-environment happy-dom

import { actionErrorOf } from "@pol/contract/outcome";
import { applyLanguages } from "@pol/locale/words";
import { bodyCid, fromHex, type RecordInput, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { ConfirmService, type ConfirmTtyStreams, KeyService } from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const pass: RecordInput = { by: DID, type: "zu.pass", key: "p1", at: 1794528000000, body: bodyCid({ to: "x" }) };

test("the dialog opens modal, says who asks for what, and the person's click is the answer", async () => {
  const root = new Context();
  await root.use(ConfirmService);
  const asking = root.get("confirm")?.confirm({ plugin: "passes", record: pass });
  const dialog = document.querySelector("dialog.pol-confirm") as HTMLDialogElement;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("「passes」要以你的身份签一条 zu.pass 记录");
  (dialog.querySelectorAll("button")[1] as HTMLButtonElement).click();
  expect(await asking).toBe(true);
  expect(document.querySelector("dialog")).toBeNull();
  await root.fiber.dispose();
});

test("a sensitive signature waits for the dialog, and pressing 不签 refuses it", async () => {
  const root = new Context();
  await root.use(ConfirmService);
  await root.use(KeyService, { sensitive: ["zu.pass"] });
  root.keys.load({ did: DID, signer });
  let signing: Promise<unknown> = Promise.resolve();
  await root.intercept("keys", { types: ["zu.pass"] }).use({
    name: "passes",
    inject: ["keys"],
    apply(ctx: Context) {
      signing = ctx.keys.sign(pass).catch((err: unknown) => err);
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  const dialog = document.querySelector("dialog.pol-confirm") as HTMLDialogElement;
  (dialog.querySelectorAll("button")[0] as HTMLButtonElement).click();
  const declined = await signing;
  expect(declined).toMatchObject({
    name: "KeyError",
    message: "the person did not confirm zu.pass for passes",
    word: "needs_approval",
  });
  expect(actionErrorOf(declined)).toMatchObject({
    code: "needs_approval",
    retryable: false,
    messageKey: "This action needs confirmation.",
  });
  expect(actionErrorOf(declined).nextStep).toBeTruthy();
  await root.fiber.dispose();
});

test("a form's words are drawn as text, with who asks and the record type kept beneath", async () => {
  const root = new Context();
  await root.use(ConfirmService);
  const asking = root.get("confirm")?.confirm({
    plugin: "app-push",
    record: pass,
    prompt: { title: "发布<b>会议纪要</b>", rows: [["版本", "1.2.0"]], yes: "签名并发布" },
  });
  const dialog = document.querySelector("dialog.pol-confirm") as HTMLDialogElement;
  expect(dialog.querySelector("h4")?.textContent).toBe("发布<b>会议纪要</b>");
  expect(dialog.querySelector("b")).toBeNull();
  expect([...dialog.querySelectorAll("dt, dd")].map((x) => x.textContent)).toEqual(["版本", "1.2.0"]);
  expect(dialog.querySelector("small")?.textContent).toBe("app-push · zu.pass");
  const [no, yes] = dialog.querySelectorAll("button");
  expect([no?.textContent, yes?.textContent]).toEqual(["取消", "签名并发布"]);
  (no as HTMLButtonElement).click();
  expect(await asking).toBe(false);
  await root.fiber.dispose();
});

test("the confirmation dialog renders English sentence and buttons when English is selected", async () => {
  await applyLanguages(["en"]);
  try {
    const root = new Context();
    await root.use(ConfirmService);
    const asking = root.get("confirm")?.confirm({ plugin: "passes", record: pass });
    const dialog = document.querySelector("dialog.pol-confirm") as HTMLDialogElement;
    expect(dialog.textContent).not.toMatch(/[㐀-鿿豈-﫿]/);
    const [no, yes] = dialog.querySelectorAll("button");
    expect([no?.textContent, yes?.textContent]).toEqual(["Don’t Sign", "Sign"]);
    (no as HTMLButtonElement).click();
    expect(await asking).toBe(false);
    await root.fiber.dispose();
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});

function mockTty(isTTY: boolean): {
  readonly streams: ConfirmTtyStreams;
  readonly output: () => string;
  readonly send: (chunk: string) => void;
  readonly end: () => void;
} {
  let written = "";
  const dataListeners = new Set<(chunk: Uint8Array | string) => void>();
  const endListeners = new Set<() => void>();
  return {
    streams: {
      stdin: {
        isTTY,
        on(event: "data" | "end" | "close", listener: ((chunk: Uint8Array | string) => void) | (() => void)) {
          if (event === "data") dataListeners.add(listener as (chunk: Uint8Array | string) => void);
          else endListeners.add(listener as () => void);
          return undefined;
        },
        removeListener(event: "data" | "end" | "close", listener: ((chunk: Uint8Array | string) => void) | (() => void)) {
          if (event === "data") dataListeners.delete(listener as (chunk: Uint8Array | string) => void);
          else endListeners.delete(listener as () => void);
          return undefined;
        },
      },
      stderr: {
        isTTY,
        write(chunk: string) {
          written += chunk;
          return true;
        },
      },
    },
    output: () => written,
    send: (chunk: string) => {
      for (const fn of [...dataListeners]) fn(chunk);
    },
    end: () => {
      for (const fn of [...endListeners]) fn();
    },
  };
}

test("headless ConfirmService defaults to deny on non-TTY, supports approve/deny policies, prompts [y/N] on TTY, and honors testing hooks", async () => {
  vi.stubGlobal("document", undefined);
  try {
    const root = new Context();
    await root.use(ConfirmService);
    const nonTty = mockTty(false);
    root.confirm.setStreams(nonTty.streams);
    expect(await root.confirm.confirm({ plugin: "passes", record: pass })).toBe(false);
    expect(nonTty.output()).toBe("");

    const tty = mockTty(true);
    root.confirm.setStreams(tty.streams);
    const firstAsk = root.confirm.confirm({
      plugin: "app-vault",
      record: pass,
      prompt: { title: "Rotate Key", rows: [["Target", DID]], yes: "Rotate" },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(tty.output()).toContain("Rotate Key (app-vault · zu.pass)");
    expect(tty.output()).toContain("Target: did:zu:ewvi7nxzyoun6zhxrhs64oiz");
    expect(tty.output()).toContain("Rotate [y/N]: ");
    tty.send("y\n");
    expect(await firstAsk).toBe(true);

    const secondAsk = root.confirm.confirm({ plugin: "passes", record: pass });
    await new Promise((r) => setTimeout(r, 0));
    tty.send("\n");
    expect(await secondAsk).toBe(false);

    const stopHook = root.confirm.setHandler((req) => req.plugin === "trusted");
    expect(await root.confirm.confirm({ plugin: "trusted", record: pass })).toBe(true);
    expect(await root.confirm.confirm({ plugin: "untrusted", record: pass })).toBe(false);
    stopHook();

    const stopEvent = root.on("confirm/ask", (req) => req.record.key === "p1");
    expect(await root.confirm.confirm({ plugin: "passes", record: pass })).toBe(true);
    stopEvent();
    await root.fiber.dispose();

    const approveRoot = new Context();
    await approveRoot.use(ConfirmService, { policy: "approve" });
    expect(await approveRoot.confirm.confirm({ plugin: "passes", record: pass })).toBe(true);
    await approveRoot.fiber.dispose();

    const denyRoot = new Context();
    await denyRoot.use(ConfirmService, { policy: "deny" });
    const denyTty = mockTty(true);
    denyRoot.confirm.setStreams(denyTty.streams);
    expect(await denyRoot.confirm.confirm({ plugin: "passes", record: pass })).toBe(false);
    expect(denyTty.output()).toBe("");
    await denyRoot.use(KeyService, { sensitive: ["zu.pass"] });
    denyRoot.keys.load({ did: DID, signer });
    let headlessDeclined: unknown;
    await denyRoot.intercept("keys", { types: ["zu.pass"] }).use({
      name: "passes",
      inject: ["keys"],
      async apply(ctx: Context) {
        headlessDeclined = await ctx.keys.sign(pass).catch((err: unknown) => err);
      },
    });
    expect(actionErrorOf(headlessDeclined)).toMatchObject({
      code: "needs_approval",
      retryable: false,
      messageKey: "This action needs confirmation.",
    });
    expect(actionErrorOf(headlessDeclined).nextStep).toBeTruthy();
    await denyRoot.fiber.dispose();
  } finally {
    vi.unstubAllGlobals();
  }
});
