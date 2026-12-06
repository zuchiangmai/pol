// @vitest-environment happy-dom

import { test, vi } from "vitest";
import { registerEventsMatrixLifecycle, verifyEventsMatrixSlice } from "./events-matrix-harness.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
registerEventsMatrixLifecycle();

test("uninstalling post, curate, spaces, and sola in turn leaves home, create, public and every manage page drawn cleanly", async () => {
  await verifyEventsMatrixSlice(["post", "curate", "spaces", "sola"]);
}, 600_000);
