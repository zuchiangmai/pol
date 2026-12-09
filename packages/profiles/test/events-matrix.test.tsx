// @vitest-environment happy-dom

import { test, vi } from "vitest";
import { registerEventsMatrixLifecycle, verifyEventsMatrixSlice } from "./events-matrix-harness.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
registerEventsMatrixLifecycle();

test("uninstalling poap, live, archive, and zutalk in turn leaves home, create, public and every manage page drawn cleanly", async () => {
  await verifyEventsMatrixSlice(["poap", "live", "archive", "zutalk"]);
}, 600_000);
