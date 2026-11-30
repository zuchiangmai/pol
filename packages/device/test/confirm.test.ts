// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { bodyCid, fromHex, type RecordInput, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { expect, test } from "vitest";
import { ConfirmService, KeyService } from "../src/index.ts";

const DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const signer = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const pass: RecordInput = { by: DID, type: "zu.pass", key: "p1", at: 1794528000000, body: bodyCid({ to: "x" }) };

test("the dialog opens modal, says who asks for what, and the person's click is the answer", async () => {
  const root = new Context();
  await root.plugin(ConfirmService);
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
  await root.plugin(ConfirmService);
  await root.plugin(KeyService, { sensitive: ["zu.pass"] });
  root.keys.load({ did: DID, signer });
  let signing: Promise<unknown> = Promise.resolve();
  await root.intercept("keys", { types: ["zu.pass"] }).plugin({
    name: "passes",
    inject: ["keys"],
    apply(ctx: Context) {
      signing = ctx.keys.sign(pass).catch((err: unknown) => err);
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  const dialog = document.querySelector("dialog.pol-confirm") as HTMLDialogElement;
  (dialog.querySelectorAll("button")[0] as HTMLButtonElement).click();
  expect(await signing).toMatchObject({ name: "KeyError", message: "the person did not confirm zu.pass for passes" });
  await root.fiber.dispose();
});

test("a form's words are drawn as text, with who asks and the record type kept beneath", async () => {
  const root = new Context();
  await root.plugin(ConfirmService);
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
    await root.plugin(ConfirmService);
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
