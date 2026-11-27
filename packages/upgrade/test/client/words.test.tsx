// @vitest-environment happy-dom
//
// The guide in the person's language: every sentence on every screen goes
// through the words (@pol/ui/words), so a person who reads English finds no
// Chinese left on the page, in the old sentences the guide keeps, in its own
// new ones, and in what the model says of a step that failed.

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { UpgradeGuide } from "../../src/client/guide.tsx";
import type { GuideSnapshot } from "../../src/guide.ts";
import { fakeGuide, LOGAN, OLD_ID, propsOf, steps, UNDER_WAY } from "./fake.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});
afterAll(async () => {
  await applyLanguages(["zh-Hans"]);
});

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function draw(first: Partial<GuideSnapshot>, sub = ""): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<UpgradeGuide {...propsOf(fakeGuide(first))} go={() => {}} sub={sub} />));
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
  return box;
}

const HAN = /\p{Script=Han}/u;
const texts = (box: HTMLElement, selector: string): string[] => [...box.querySelectorAll(selector)].map((el) => el.textContent ?? "");

test("the old recovery key's page and the identity's card are in English", async () => {
  const key = await draw({}, "key");
  expect(key.querySelector(".v2bar h1")?.textContent).toBe("Sign In");
  expect(key.querySelector("h2")?.textContent).toBe("Enter your recovery key from the old version");
  expect(key.querySelector("button[type=submit]")?.textContent).toBe("Continue");
  expect(key.querySelector("input")?.getAttribute("aria-label")).toBe("Recovery key from the old version");
  expect(key.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("Back");
  expect(key.textContent).not.toMatch(HAN);

  const card = await draw({ found: [LOGAN] });
  expect(card.querySelector(".v2bar h1")?.textContent).toBe("Upgrade Your Identity");
  expect(card.querySelector(".upg-sub")?.textContent).toBe("Old version");
  expect(texts(card, ".upg-card .upg-row")).toEqual(["Name@logan", "RoleCoordinator", "Records128"]);
  // Two sentences of one paragraph, with the space English puts between them.
  expect(card.querySelector(".upg-card + p")?.textContent).toBe(
    "After the upgrade, you’re still the same person in the new version. The old version’s data on this device is only read, never changed or deleted.",
  );
  expect(card.querySelector("button.btn")?.textContent).toBe("Upgrade to the new version");
  expect(card.textContent).not.toMatch(HAN);
});

test("the steps, as they run, with no way to the city, failed, and done, are in English", async () => {
  const running = await draw({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({
      name: { state: "offline" },
      standing: { state: "waiting", detail: { resident: false, roles: [] } },
      records: { state: "running", detail: { written: 86, total: 128 } },
      intake: { state: "waiting" },
    }),
  });
  expect(running.querySelector("h2")?.textContent).toBe("Moving your data…");
  expect(texts(running, "li.upg-row .upg-stat")).toEqual([
    "✓Created",
    "Offline. Continues when you’re online.",
    "Waiting for the city",
    "Signing again · 86 of 128",
    "Waiting",
  ]);
  expect(texts(running, "li.upg-row > span:first-child")).toEqual([
    "Identity IDYour signing key is unchanged",
    "Name",
    "Role",
    "Records",
    "Auto-Import",
  ]);
  expect(running.querySelector("[role=progressbar]")?.getAttribute("aria-label")).toBe("Move progress");
  expect(running.querySelector(".upg-note")?.textContent).toBe("You can leave this page. The move continues in the background.");
  expect(running.querySelector("button.btn")?.textContent).toBe("Go to Home");
  expect(running.textContent).not.toMatch(HAN);

  // What the model says in source words is said in the person's: its own sentence, and the one for the city's refusal.
  const failed = await draw({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({
      name: { state: "failed", detail: { error: "这个句柄已被使用，请换一个。" } },
      records: { state: "failed", detail: { written: 0, total: 0, refused: "key-not-current" } },
    }),
  });
  expect(texts(failed, ".upg-bad")).toEqual([
    "This handle is taken. Choose another one.",
    "The old key on this device is no longer the one this old identity uses (the key was changed on another device). Your old records were not signed again; please upgrade on the device where the key was changed.",
  ]);
  expect(failed.textContent).not.toMatch(HAN);

  const done = await draw({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "same",
    steps: steps({ records: { detail: { written: 125, waiting: 3 } }, intake: { state: "done" } }),
  });
  expect(done.querySelector("h2")?.textContent).toBe("Move complete");
  expect(texts(done, "li.upg-row .upg-stat")).toEqual(["✓Created", "✓@logan", "✓Coordinator", "✓125 signed again", "✓Restored"]);
  expect(done.querySelector(".upg-note")?.textContent).toBe(
    "3 more wait for others to upgrade too; they’re added automatically each time you open the app.",
  );
  expect(done.textContent).not.toMatch(HAN);
});

test("the name, the identity that is upgraded already, and the wait for the city are in English", async () => {
  const name = await draw({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({ name: { state: "waiting", detail: { why: "none" } } }),
  });
  expect(name.querySelector("label")?.textContent).toBe("Name");
  expect(name.querySelector(".id-name-field + p")?.textContent).toBe("Others can find you by your handle.");
  expect(name.textContent).not.toMatch(HAN);

  const taken = await draw({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "taken",
    steps: [{ id: "identity", state: "failed", detail: { why: "other-key" }, at: 1 }],
  });
  expect(taken.querySelector("h2")?.textContent).toBe("This identity is already upgraded.");
  expect(taken.querySelector("h2 + p")?.textContent).toBe(
    "The old version’s identity “Logan” was upgraded to the new version on another device. Sign in to the new identity.",
  );
  expect(texts(taken, "button.id-choice b")).toEqual(["I have a device that's signed in", "I don't have a device that's signed in"]);
  expect(taken.textContent).not.toMatch(HAN);

  const waits = await draw({
    found: [LOGAN, { id: "b".repeat(64), name: "Bo" }],
    old: { id: OLD_ID },
    outcome: "wait",
    steps: [{ id: "identity", state: "offline", detail: { why: "offline" }, at: 1 }],
  });
  expect(waits.querySelector(".upg-status")?.textContent).toContain("Can’t connect to the city");
  expect(waits.textContent).toContain("This device has 2 identities from the old version.");
  expect(waits.textContent).not.toMatch(HAN);
});
