// @vitest-environment happy-dom
// The name on 身份 (identity/me-name.ts): read from garden, changed in 园地.

import { expect, test } from "vitest";
import { nameLine } from "../src/identity/me-name.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a taken name links to the person's page; none says where to take one; the button opens 园地", async () => {
  const went: string[] = [];
  const named = nameLine({ mine: async () => ({ name: "harbor" }), gardenPath: "/app/garden", go: (p) => went.push(p) });
  await flush();
  expect(named.querySelector("a")?.getAttribute("href")).toBe("/@harbor");
  named.querySelector("button")?.click();
  expect(went).toEqual(["/app/garden"]);
  const none = nameLine({ mine: async () => ({ name: null }), gardenPath: "/app/garden", go: () => {} });
  await flush();
  expect(none.textContent).toContain("还没有");
  const off = nameLine({ mine: async () => Promise.reject(new Error("offline")), gardenPath: "/app/garden", go: () => {} });
  await flush();
  expect(off.textContent).toContain("无法连接到本城");
});
