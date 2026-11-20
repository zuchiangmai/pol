// @vitest-environment happy-dom
// 连接新设备 (identity/link-check.ts, link-pages.ts): the code and the number
// both devices show. The new device shows its code at once with the time it
// has left; the page a phone's camera opens (/link) asks before it seals and
// sends the key, and both show six digits; the new device takes the key only on
// 一致. Made-up keys through a stand-in relay; no camera, no network.

import { keyMessage, newLoginCode, randomSecretKey, readKeyMessage, readLoginCode, sealKey } from "@pol/zu";
import { expect, test } from "vitest";
import { checkNumber, epkOf, spaced } from "../src/identity/link-check.ts";
import { givePanel, linkPanel, receivePanel } from "../src/identity/link-pages.ts";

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

test("a phone's camera opens /link: it asks before anything is handed over, both show one number, the key is taken on 一致", async () => {
  const secret = randomSecretKey();
  const did = `did:zu:${"a".repeat(24)}`;
  const relay = new Map<string, Uint8Array>();
  const accepted: Uint8Array[] = [];
  const codes: string[] = [];
  const kit = async () => ({
    qr: async (text: string) => {
      codes.push(text);
      return `<svg data-text="${text.length}"></svg>`;
    },
    lens: () => () => {},
  });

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
    current: async () => "did:zu:someoneelse",
    city: "Zuzalu ChiangMai",
  });
  document.body.replaceChildren(receiving.el);
  await flush();
  // The code at once, Signal's three steps under it, and the time it has left.
  expect(receiving.el.textContent).toContain("用手机扫码登录");
  expect([...receiving.el.querySelectorAll(".id-steps li")].map((li) => li.textContent)).toEqual([
    "在已登录的设备上打开「Zuzalu ChiangMai」",
    "点头像，再点「连接新设备」；或者用手机相机",
    "扫描此二维码",
  ]);
  expect(receiving.el.textContent).toContain("5:00 后失效");
  expect(receiving.el.querySelector(".id-qr svg")).not.toBeNull();
  expect(codes[0]).toMatch(/^https:\/\/city\.test\/\.well-known\/zu-relay\/[0-9a-f]{32}#/);

  let done = 0;
  const opened = linkPanel({
    code: codes[0] as string,
    give: {
      did,
      secret,
      post: async (roomUrl, sealed) => void relay.set(roomUrl, sealed),
      name: async () => "试用居民",
      cityOf: async (origin) => (origin === "https://city.test" ? "zutest" : undefined),
      done: () => void done++,
    },
    city: "zutest",
    appName: "城",
  });
  document.body.append(opened.el);
  await flush();
  expect(opened.el.textContent).toContain("让新设备登录「试用居民」？");
  expect(opened.el.textContent).toContain("zutest");
  expect(opened.el.textContent).toContain("city.test");
  expect(relay.size).toBe(0); // opening the page hands nothing over
  [...opened.el.querySelectorAll("button")].find((b) => b.textContent === "允许")?.click();
  await flush(60);
  expect(opened.el.textContent).toContain("核对数字");
  const giverNumber = opened.el.querySelector(".id-code")?.textContent;
  expect(giverNumber).toMatch(/^\d{3} \d{3}$/);

  expect(receiving.el.textContent).toContain("登录这台设备");
  expect(receiving.el.querySelector(".id-code")?.textContent).toBe(giverNumber);
  expect(receiving.el.textContent).toContain(did);
  expect(receiving.el.textContent).toContain("这台设备上现在的身份会被替换。");
  expect(accepted).toEqual([]);
  [...receiving.el.querySelectorAll("button")].find((b) => b.textContent === "一致，登录")?.click();
  await flush();
  expect(accepted).toHaveLength(1);
  expect(readKeyMessage(accepted[0] as Uint8Array)?.key).toEqual(secret);
  [...opened.el.querySelectorAll("button")].find((b) => b.textContent === "完成")?.click();
  expect(done).toBe(1);
  receiving.stop();
});

test("the viewfinder refuses what is not a code, and 取消 hands nothing over", async () => {
  let hit: (code: string) => void = () => {};
  let done = 0;
  const posted: string[] = [];
  const giving = givePanel({
    kit: async () => ({
      lens: (_box: HTMLElement, onHit: (code: string) => void) => {
        hit = onHit;
        return () => {};
      },
    }),
    did: "did:zu:x",
    secret: randomSecretKey(),
    post: async (roomUrl) => void posted.push(roomUrl),
    name: async () => undefined,
    cityOf: async () => undefined,
    done: () => void done++,
  });
  document.body.replaceChildren(giving.el);
  await flush();
  hit("https://city.test/somewhere");
  await flush();
  expect(giving.el.textContent).toContain("此码无效");
  hit((await newLoginCode("https://city.test")).url);
  await flush();
  expect(giving.el.textContent).toContain("让新设备登录你的身份？");
  [...giving.el.querySelectorAll("button")].find((b) => b.textContent === "取消")?.click();
  expect(done).toBe(1);
  expect(posted).toEqual([]);
});

test("/link on a browser without the identity says where it is; a link cut short says so", async () => {
  const code = (await newLoginCode("https://city.test")).url;
  const none = linkPanel({ code, give: undefined, city: "zutest", appName: "城" });
  expect(none.el.textContent).toContain("这台设备还没有登录");
  expect(none.el.textContent).toContain("请用已登录 zutest 的手机扫描这个码。");
  expect(none.el.textContent).toContain("已把「城」添加到主屏幕？");
  // It names the avatar's row as 设置 names it: one action, one name.
  expect(none.el.textContent).toContain("再点「连接新设备」。");
  const cut = linkPanel({ code: "https://city.test/.well-known/zu-relay/abc", give: undefined, city: "zutest", appName: "城" });
  expect(cut.el.textContent).toContain("这个链接不完整");
});

test("a code nobody scans in time says so and offers a new one", async () => {
  const receiving = receivePanel({
    kit: async () => ({ qr: async () => "<svg></svg>" }),
    newCode: () => newLoginCode("https://city.test"),
    wait: async () => undefined,
    accept: async () => {},
  });
  document.body.replaceChildren(receiving.el);
  await flush();
  expect(receiving.el.textContent).toContain("码已过期");
  expect([...receiving.el.querySelectorAll("button")].map((b) => b.textContent)).toContain("重新生成");
});
