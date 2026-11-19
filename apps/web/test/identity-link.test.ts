// @vitest-environment happy-dom
// 连接新设备 (identity/link-check.ts, link-pages.ts): the code and the number
// both devices show. The giving page scans (here: is pasted) the new device's
// code, seals the key and shows six digits; the new device opens what came
// through a stand-in relay and shows the same six; a message sealed by someone
// else shows another number. Made-up keys; no camera, no network.

import { keyMessage, newLoginCode, randomSecretKey, readKeyMessage, readLoginCode, sealKey } from "@pol/zu";
import { expect, test } from "vitest";
import { checkNumber, epkOf, spaced } from "../src/identity/link-check.ts";
import { givePanel, receivePanel } from "../src/identity/link-pages.ts";

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

test("both sides work out the same six digits; another sealer's key gives other digits", async () => {
  const code = await newLoginCode("https://city.test");
  const msg = keyMessage("did:zu:x", randomSecretKey());
  const a = await sealKey(code.url, msg);
  const b = await sealKey(code.url, msg);
  const epkA = epkOf(a.sealed) as Uint8Array;
  const giver = checkNumber(readLoginCode(code.url).publicKey, epkA);
  expect(giver).toMatch(/^\d{6}$/);
  expect(checkNumber(code.publicKey, epkA)).toBe(giver);
  expect(checkNumber(code.publicKey, epkOf(b.sealed) as Uint8Array)).not.toBe(giver);
  expect(spaced("012345")).toBe("012 345");
  expect(epkOf(new Uint8Array([1, 2, 3]))).toBeUndefined();
});

test("handing an identity over: the same number on both pages, and the key is taken only on 一致", async () => {
  const secret = randomSecretKey();
  const did = `did:zu:${"a".repeat(24)}`;
  const relay = new Map<string, Uint8Array>();
  const accepted: Uint8Array[] = [];
  const kit = async () => ({ qr: async (text: string) => `<svg data-text="${text.length}"></svg>`, lens: () => () => {} });

  const receiving = receivePanel({
    kit,
    newCode: () => newLoginCode("https://city.test"),
    wait: async (roomUrl) => {
      for (let i = 0; i < 200; i++) {
        const got = relay.get(roomUrl);
        if (got) return got;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return undefined;
    },
    accept: async (bytes) => {
      accepted.push(bytes);
    },
  });
  document.body.replaceChildren(receiving.el);
  (receiving.el.querySelector("button") as HTMLButtonElement).click();
  await flush();
  const shown = receiving.el.querySelector(".mono")?.textContent ?? "";
  expect(shown).toMatch(/^https:\/\/city\.test\/\.well-known\/zu-relay\//);
  expect(receiving.el.querySelector(".id-qr svg")).not.toBeNull();

  const giving = givePanel({ kit, did, secret, post: async (roomUrl, sealed) => void relay.set(roomUrl, sealed) });
  document.body.append(giving.el);
  (giving.el.querySelector("textarea") as HTMLTextAreaElement).value = shown;
  (giving.el.querySelector("button") as HTMLButtonElement).click();
  await flush();
  expect(giving.el.textContent).toContain("把这个身份交给 https://city.test？");
  const giverNumber = giving.el.querySelector(".id-code")?.textContent;
  expect(giverNumber).toMatch(/^\d{3} \d{3}$/);
  [...giving.el.querySelectorAll("button")].find((b) => b.textContent === "交出")?.click();
  await flush(60);
  expect(giving.el.textContent).toContain("已交出");

  expect(receiving.el.textContent).toContain("请核对两台设备上的数字是否一致");

  expect(receiving.el.querySelector(".id-code")?.textContent).toBe(giverNumber);
  expect(receiving.el.textContent).toContain(did);
  expect(accepted).toEqual([]);
  [...receiving.el.querySelectorAll("button")].find((b) => b.textContent === "一致，登录")?.click();
  await flush();
  expect(accepted).toHaveLength(1);
  expect(readKeyMessage(accepted[0] as Uint8Array)?.key).toEqual(secret);
});

test("a pasted text that is not a code is refused", async () => {
  const giving = givePanel({
    kit: async () => ({ lens: () => () => {} }),
    did: "did:zu:x",
    secret: randomSecretKey(),
    post: async () => {},
  });
  document.body.replaceChildren(giving.el);
  (giving.el.querySelector("textarea") as HTMLTextAreaElement).value = "https://city.test/somewhere";
  (giving.el.querySelector("button") as HTMLButtonElement).click();
  await flush();
  expect(giving.el.textContent).toContain("此码无效");
});
