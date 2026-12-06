// @vitest-environment happy-dom

import { test, vi } from "vitest";
import { registerEventsMatrixLifecycle, verifyEventsMatrixSlice } from "./events-matrix-harness.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
registerEventsMatrixLifecycle();

test("uninstalling plaza, echo, and podcast in turn leaves home, create, public and every manage page drawn cleanly", async () => {
  await verifyEventsMatrixSlice(["plaza", "echo", "podcast"]);
}, 600_000);
