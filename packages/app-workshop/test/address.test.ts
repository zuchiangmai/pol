import { appId } from "@pol/contract/market";
import { describe, expect, test } from "vitest";
import { sentForApp } from "../src/client/address.ts";

const none = (): boolean => false;
const q = (from: string): string => `?${new URLSearchParams({ from }).toString()}`;

describe("an app another page sent the person to install", () => {
  test("the app's page with a safe ?from= of a page here is an errand for that app, by name or by ID", () => {
    expect(sentForApp(q("/events/new"), "poap", none)).toEqual({ key: "poap", back: "/events/new" });
    const id = appId("pol", "zutalk");
    expect(sentForApp(q("/events/a~b/manage/settings"), `app/${id}`, none)).toEqual({ key: id, back: "/events/a~b/manage/settings" });
  });

  test("an app already here, the list, 已装 or 系统 is no errand", () => {
    expect(sentForApp(q("/events/new"), "poap", (key) => key === "poap")).toBeUndefined();
    for (const path of ["", "installed", "system", "installed/x", "poap/extra"])
      expect(sentForApp(q("/events/new"), path, none)).toBeUndefined();
  });

  test("no from, or one that is not a page of this site, is no errand", () => {
    for (const search of [
      "",
      "?from=",
      q("https://evil.example/"),
      q("//evil.example/x"),
      q("javascript:alert(1)"),
      q("/a\\b"),
      q("/a\nb"),
      q("events/new"),
      "?from=%2F%2Fevil.example",
      `?from=${encodeURIComponent(`/${"x".repeat(3000)}`)}`,
    ]) {
      expect(sentForApp(search, "poap", none), search).toBeUndefined();
    }
  });

  test("the first from is the one read", () => {
    expect(sentForApp(`${q("/events/new")}&from=%2Fother`, "poap", none)).toEqual({ key: "poap", back: "/events/new" });
  });
});
