import { expect, test } from "vitest";
import { appKeyMissing, insSignInVia } from "../src/app-keys.ts";
import type { EmbassyAppKey } from "../src/model.ts";

const key = (name: string, set: boolean): EmbassyAppKey => ({ name, set, from: set ? "city" : "" });
const fbSet = [key("appId", true), key("appSecret", true)];
const insEmpty = [key("configId", false), key("appId", false), key("appSecret", false)];

test("Instagram with no keys of its own reuses Facebook's pair, as svc-social does", () => {
  expect(appKeyMissing("ins", { ins: insEmpty, fb: fbSet })).toBe(false);
  expect(appKeyMissing("ins", { ins: insEmpty, fb: [key("appId", true), key("appSecret", false)] })).toBe(true);
  expect(appKeyMissing("ins", { ins: insEmpty })).toBe(true);
});

test("Instagram with keys of its own needs both its App ID and secret, with or without a Config ID", () => {
  expect(appKeyMissing("ins", { ins: [key("configId", false), key("appId", true), key("appSecret", true)], fb: [] })).toBe(false);
  expect(appKeyMissing("ins", { ins: [key("configId", true), key("appId", true), key("appSecret", false)], fb: fbSet })).toBe(true);
  expect(appKeyMissing("ins", { ins: [key("configId", true), key("appId", false), key("appSecret", false)], fb: fbSet })).toBe(false);
});

test("other platforms need every part, and keys not yet read never block", () => {
  expect(appKeyMissing("fb", { fb: fbSet })).toBe(false);
  expect(appKeyMissing("x", { x: [key("clientId", true), key("clientSecret", false)] })).toBe(true);
  expect(appKeyMissing("x", { x: [] })).toBe(true);
  expect(appKeyMissing("ins", undefined)).toBe(false);
  expect(appKeyMissing("threads", { fb: fbSet })).toBe(false);
});

test("Instagram signs in on its own page only with its own App ID and secret and no Config ID, as svc-social does", () => {
  expect(insSignInVia({ ins: [key("configId", false), key("appId", true), key("appSecret", true)], fb: fbSet })).toBe("instagram");
  expect(insSignInVia({ ins: insEmpty, fb: fbSet })).toBe("facebook");
  expect(insSignInVia({ ins: [key("configId", true), key("appId", true), key("appSecret", true)], fb: fbSet })).toBe("facebook");
  expect(insSignInVia({ fb: fbSet })).toBeUndefined();
  expect(insSignInVia(undefined)).toBeUndefined();
});
