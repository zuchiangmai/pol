// The workshop's pages at addresses of their own (packages/ui pages/workshop.ts): where
// in the workshop an address is, where the page was opened from, and the
// moves the workshop makes through the shell's history.

import { arriving } from "@pol/ui-layout/back";
import { expect, test } from "vitest";
import { cameForApp, inWorkshop, workshopAt } from "../src/pages/workshop.ts";

const nowhere = { back: () => {} };

test("each of the workshop's pages is an address under /workshop", () => {
  expect(inWorkshop("/workshop")).toBe("");
  expect(inWorkshop("/workshop/")).toBe("");
  expect(inWorkshop("/workshop/installed")).toBe("installed");
  expect(inWorkshop("/workshop/events")).toBe("events");
  expect(inWorkshop("/workshop/app/kjgul7cvwd46av3srsqlfwfwoo/")).toBe("app/kjgul7cvwd46av3srsqlfwfwoo");
  expect(inWorkshop("/workshop/installed/data%2Dhealth")).toBe("installed/data-health");
  // A part that is not a well-formed escape is taken as it is.
  expect(inWorkshop("/workshop/a%zz")).toBe("a%zz");
  expect(inWorkshop("/workshopping")).toBeUndefined();
  expect(inWorkshop("/push")).toBeUndefined();
});

test("the workshop moves to its pages through the shell, and back one step in history", () => {
  const moved: string[] = [];
  let backs = 0;
  const at = workshopAt("/workshop/events", arriving("/workshop"), (address) => moved.push(address), {
    back: () => {
      backs += 1;
    },
  });
  expect(at.path).toBe("events");
  expect(at.from).toBe("");
  at.go("app/kjgul7cvwd46av3srsqlfwfwoo");
  at.go("");
  at.go("installed/a b");
  expect(moved).toEqual(["/workshop/app/kjgul7cvwd46av3srsqlfwfwoo", "/workshop", "/workshop/installed/a%20b"]);
  at.back();
  expect(backs).toBe(1);
});

test("the page knows which of the workshop's pages it was opened from, if any", () => {
  const from = (state: unknown): string | undefined => workshopAt("/workshop/events", state, () => {}, nowhere).from;
  expect(from(arriving("/workshop"))).toBe("");
  expect(from(arriving("/workshop/installed?x=1"))).toBe("installed");
  // From another page of the shell, or straight from a link: none.
  expect(from(arriving("/"))).toBeUndefined();
  expect(from(arriving("/app/kjgul7cvwd46av3srsqlfwfwoo"))).toBeUndefined();
  expect(from(null)).toBeUndefined();
});

test("the workshop opened from such an address goes back there once that app is installed; from anywhere else it stays", () => {
  const appOf = (address: string): string | undefined => (address.startsWith("/podcast") ? "podcast" : undefined);
  expect(cameForApp("/podcast/s/1", appOf, () => false)).toBe("podcast");
  expect(cameForApp("/podcast", appOf, (name) => name === "podcast")).toBeUndefined();
  expect(cameForApp("/workshop", appOf, () => false)).toBeUndefined();
  expect(cameForApp(undefined, appOf, () => false)).toBeUndefined();
});
