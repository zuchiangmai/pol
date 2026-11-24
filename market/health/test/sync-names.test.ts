// pol: the device names LAN sync hellos carry (src/client/lib/health/sync/names.ts), as agreed with the desktop app.

import { describe, expect, it } from "vitest";
import { browserName, peerKind, webName } from "../src/client/lib/health/sync/names.ts";

const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const WIN_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";

describe("LAN sync device names", () => {
  it("the web names its browser, not its platform", () => {
    expect([MAC_CHROME, MAC_SAFARI, WIN_EDGE, FIREFOX, IPHONE_CHROME].map((ua) => browserName(ua))).toEqual([
      "Chrome",
      "Safari",
      "Edge",
      "Firefox",
      "Chrome",
    ]);
    expect(browserName(MAC_CHROME, [{ brand: "Not A;Brand" }, { brand: "Microsoft Edge" }, { brand: "Chromium" }])).toBe("Edge");
    expect(webName(MAC_CHROME)).toBe("Health web · Chrome");
    expect(webName("something else")).toBe("Health web");
  });

  it("reads the desktop's names, today's and older ones, and the web's", () => {
    expect(peerKind("Health for Mac")).toEqual({ kind: "desktop", os: "Mac" });
    expect(peerKind("Health for Windows")).toEqual({ kind: "desktop", os: "Windows" });
    expect(peerKind("Health 0.1.0 · macos")).toEqual({ kind: "desktop", os: "Mac" });
    expect(peerKind("Health 0.1.0 · linux")).toEqual({ kind: "desktop", os: "Linux" });
    expect(peerKind("Health web · Safari")).toEqual({ kind: "web", browser: "Safari" });
    expect(peerKind("Health web")).toEqual({ kind: "web", browser: "" });
    expect(peerKind("Health 0.1.0 · plan9")).toEqual({ kind: "other", name: "Health 0.1.0 · plan9" });
    expect(peerKind("")).toEqual({ kind: "other", name: "" });
  });
});
