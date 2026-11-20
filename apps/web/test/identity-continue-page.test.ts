// @vitest-environment happy-dom
// The welcome that continues a V0.2 identity (identity/continue-page.ts), with
// a made-up keyring of two identities: a picker, the one V0.2 had open first;
// what happened is said on the page; a wait leaves the buttons to try again;
// an old identity taken by another key's did:zu makes nothing here.

import { type OldEntry, type OldIdentity, type Outcome, ordered } from "@pol/upgrade/device";
import { expect, test } from "vitest";
import { continuePage, outcomeText } from "../src/identity/continue-page.ts";

const seed = (n: number) => ({ type: "seed", seed: new Uint8Array(32).fill(n) });
const keyring: OldEntry[] = [
  { id: "b".repeat(64), v: 2, name: "乙", created: 1, sign: { privateKey: seed(2) } },
  { id: "a".repeat(64), v: 2, name: "甲", created: 2, sign: { privateKey: seed(1) } },
];

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount(outcomes: Outcome[]) {
  const ran: OldIdentity[] = [];
  const went: string[] = [];
  const olds = ordered(keyring, "a".repeat(64));
  const page = continuePage(olds, {
    run: async (old) => {
      ran.push(old);
      const next = outcomes.shift();
      if (!next) throw new Error("目录不回答");
      return next;
    },
    go: (path) => went.push(path),
  });
  document.body.replaceChildren(page);
  const pick = (name: string) =>
    [...page.querySelectorAll<HTMLButtonElement>(".id-olds button")].find((b) => b.textContent?.includes(name));
  return { page, ran, went, pick, status: () => page.querySelector(".id-status")?.textContent ?? "" };
}

test("several identities: one button each, the one V0.2 had open first, and what comes along is said", () => {
  const { page, pick } = mount([]);
  const names = [...page.querySelectorAll(".id-olds button")].map((b) => b.textContent);
  expect(names).toEqual(["以「甲」继续", "以「乙」继续"]);
  expect(pick("甲")?.className).toContain("primary");
  expect(page.textContent).toContain("这台设备上有 2 个旧版的身份");
  expect(page.textContent).toContain("会带过来");
  expect(page.textContent).toContain("不会带过来");
  expect(page.textContent).toContain("只读，不改也不删");
});

test("with no answer from the city nothing is made, the page says so, and the buttons work again", async () => {
  const { ran, pick, status } = mount([{ state: "wait", why: "offline" }]);
  pick("乙")?.click();
  expect(pick("乙")?.disabled).toBe(true);
  await flush();
  expect(ran.map((o) => o.id)).toEqual(["b".repeat(64)]);
  expect(status()).toContain("联网后再点一次");
  expect(status()).toContain("不变成两个人");
  expect(pick("乙")?.disabled).toBe(false);
});

test("continued: what was carried over is said, and the way on is the desktop or the passport", async () => {
  const { page, went, pick, status } = mount([
    { state: "done", did: "did:zu:x", made: true, carried: { written: 4, same: 0, waiting: 1 } },
  ]);
  pick("甲")?.click();
  await flush();
  expect(status()).toContain("新版的身份建好了");
  expect(status()).toContain("重签了 4 条");
  expect(status()).toContain("还有 1 条要等相关的人也升级");
  const into = [...page.querySelectorAll("button")].find((b) => b.textContent === "进入桌面");
  into?.click();
  expect(went).toEqual(["/"]);
});

test("an old identity that has its did:zu already, on another key: nothing is made here, and the page says how to get to it", async () => {
  const { page, pick, status } = mount([{ state: "taken", did: "did:zu:theirs" }]);
  pick("甲")?.click();
  await flush();
  // Until the upgrade's own view says it, in the words for a key changed elsewhere: the way on is the same.
  expect(status()).toContain("这个身份已在别的设备上升级过");
  expect(status()).toContain("请使用恢复密钥登录，或从已登录的设备连接");
  expect(status()).not.toContain("已升级：");
  expect([...page.querySelectorAll("button")].some((b) => b.textContent === "进入桌面")).toBe(false);
  expect(pick("甲")?.disabled).toBe(false);
});

test("continued with no name in the city: the way on leads to where a name is taken", async () => {
  const { page, went, pick } = mount([
    { state: "done", did: "did:zu:x", made: true, carried: { written: 1, same: 0, waiting: 0 }, needsName: true },
  ]);
  pick("甲")?.click();
  await flush();
  [...page.querySelectorAll("button")].find((b) => b.textContent === "进入桌面")?.click();
  expect(went).toEqual(["/new"]);
});

test("one identity: a plain upgrade button; a failure is said and can be tried again", async () => {
  const one = continuePage([keyring[1] as OldEntry], { run: async () => Promise.reject(new Error("目录不回答")), go: () => {} });
  document.body.replaceChildren(one);
  const button = one.querySelector<HTMLButtonElement>(".id-olds button");
  expect(button?.textContent).toBe("升级到新版");
  expect(one.textContent).toContain("旧版的身份「甲」");
  button?.click();
  await flush();
  expect(one.querySelector(".id-status")?.textContent).toBe("没有升级成功：目录不回答");
  expect(button?.disabled).toBe(false);
});

test("a link the city refuses: nothing is said to be signed again, the person is told what to do, with the code", () => {
  const said = (refused: string): string =>
    outcomeText({ state: "done", did: "did:zu:x", made: true, carried: { written: 0, same: 0, waiting: 0, refused } });
  // The key was changed on another device: upgrade there.
  expect(said("key-not-current")).toContain("请在换过钥匙的那台设备上升级");
  expect(said("key-not-current")).not.toContain("重签了");
  // The city's V0.2 data has no log for this identity, or the log does not check: the code goes to a coordinator.
  expect(said("no-did-log")).toContain("请把这个代码告诉本城的协调者：no-did-log");
  expect(said("did-log-forked")).toContain("did-log-forked");
  expect(said("statement-unverified")).toContain("statement-unverified");
  // The new identity stands in every case.
  for (const code of ["no-did-log", "did-log-invalid", "statement-other-did"]) expect(said(code)).toContain("新身份已经建好");
});
