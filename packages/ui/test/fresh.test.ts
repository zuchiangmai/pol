import { expect, test, vi } from "vitest";
import { breakOutOfStaleShell } from "../src/fresh.ts";

const memory = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
};

const workers = () => {
  const update = vi.fn(async () => undefined);
  const reg = { update, installing: null, waiting: null } as unknown as ServiceWorkerRegistration;
  return { update, sw: { getRegistrations: vi.fn(async () => [reg]) } };
};

test("a stale shell on /@handle updates workers and reloads once per path", async () => {
  const session = memory();
  const { update, sw } = workers();
  const reload = vi.fn();
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: "", reload }, sw, session)).toBe(true);
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledTimes(1);
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: "", reload }, sw, session)).toBe(false);
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: "#events", reload }, sw, memory())).toBe(true);
});

test("visa invites, app paths and missing workers stay with the shell", () => {
  const { sw } = workers();
  const reload = vi.fn();
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: "#k3Jd9sLq0aZx7Yb2Wc4VnA", reload }, sw, memory())).toBe(false);
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: `#${"a1".repeat(16)}`, reload }, sw, memory())).toBe(false);
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: `#${"abcdef".repeat(5)}ab`, reload }, sw, memory())).toBe(false);
  expect(breakOutOfStaleShell({ pathname: "/passport", hash: "", reload }, sw, memory())).toBe(false);
  expect(breakOutOfStaleShell({ pathname: "/@yamu", hash: "", reload }, undefined, memory())).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});
