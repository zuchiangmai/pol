// The address the host's OAuth callback sends the browser back to says how the sign-in went.

import { expect, test } from "vitest";
import { signInFrom } from "../src/client/sign-in.ts";

test("reads a connected platform, a failure with its platform, and a failure from an older host without one", () => {
  expect(signInFrom("?connected=x")).toEqual({ platform: "x", connected: true, reason: "" });
  expect(signInFrom("?social_err=denied&platform=ins")).toEqual({ platform: "ins", connected: false, reason: "denied" });
  expect(signInFrom("?social_err=expired")).toEqual({ connected: false, reason: "expired" });
});

test("anything else is not a sign-in coming back", () => {
  expect(signInFrom("")).toBeNull();
  expect(signInFrom("?connected=myspace")).toBeNull();
  expect(signInFrom("?tab=queue")).toBeNull();
  expect(signInFrom("?connect=x")).toEqual({ connected: false, reason: "", openConnect: "x" });
  expect(signInFrom("?draft=d-42")).toEqual({ connected: false, reason: "", draftId: "d-42" });
});
