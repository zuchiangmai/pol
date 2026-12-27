// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ state: "opening" }));
vi.mock("../src/client/parts.tsx", async (real) => ({
  ...(await real<typeof import("../src/client/parts.tsx")>()),
  useLive: () => ({ useDb: (pick: (s: { state: string }) => unknown) => pick(db) }),
}));

import type { Deps } from "../src/client/deps.ts";
import { useSeries } from "../src/client/room/room-data.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const box = document.createElement("div");
const root = createRoot(box);
afterEach(() => act(() => root.unmount()));

function Page({ deps, turn }: { deps: Deps; turn: number }) {
  const { series, failed, retry } = useSeries(deps, "r", 0, 1_000, 10, turn);
  return (
    <button type="button" onClick={retry}>
      {failed ? "failed" : series ? "shown" : "waiting"}
    </button>
  );
}

it("asks for the readings once the database opens, keeps them while it is away, and asks again after a failure", async () => {
  let fail = false;
  const roomSeries = vi.fn(async () => {
    if (fail) throw new Error("busy");
    return [];
  });
  const deps = { db: { rpc: { roomSeries } } } as Partial<Record<keyof Deps, unknown>> as Deps;
  const draw = (turn: number) => act(async () => root.render(<Page deps={deps} turn={turn} />));
  await draw(0);
  expect(box.textContent).toBe("waiting");
  db.state = "ready";
  await draw(0);
  expect(box.textContent).toBe("shown");
  db.state = "opening";
  await draw(0);
  expect(box.textContent).toBe("shown");
  db.state = "ready";
  fail = true;
  await draw(1);
  expect(box.textContent).toBe("failed");
  fail = false;
  await act(async () => box.querySelector("button")?.click());
  expect(box.textContent).toBe("shown");
});
