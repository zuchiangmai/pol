import { expect, test } from "vitest";
import { ANDROID_PAGE, apkOf, appPageOf, latestApk, sentToApp, webPageOf } from "../src/client/get-app.ts";

test("opening the seca mBCA Pro and VALD ForceDecks pages sends them to the app's download page, unless they asked to stay on the web", () => {
  expect(sentToApp("s/seca-mbca-01", "")).toBe("seca-mbca-01");
  expect(sentToApp("s/forcedecks-01/", "")).toBe("forcedecks-01");
  expect(sentToApp("s/forcedecks-01", "?web=1")).toBeNull();
  expect(sentToApp("s/kickr-01", "")).toBeNull();
  expect(sentToApp("d/seca-mbca-01", "")).toBeNull();
  expect(sentToApp("", "")).toBeNull();
});

test("the download page and the way back keep the path the page lives under", () => {
  expect(appPageOf("/health/s/seca-mbca-01", "seca-mbca-01")).toBe("/health/app?from=seca-mbca-01");
  expect(appPageOf("/health/s/forcedecks-01/", "forcedecks-01")).toBe("/health/app?from=forcedecks-01");
  expect(webPageOf("/health/app", "forcedecks-01")).toBe("/health/s/forcedecks-01?web=1");
  expect(sentToApp("s/forcedecks-01", new URL(webPageOf("/health/app", "forcedecks-01"), "https://x.test").search)).toBeNull();
});

const RELEASE = {
  tag_name: "v0.1.0",
  assets: [
    { name: "notes.txt", browser_download_url: "https://github.com/zuchiangmai/PhysiMind/releases/download/v0.1.0/notes.txt" },
    {
      name: "PhysiMind-0.1.0-android.apk",
      browser_download_url: "https://github.com/zuchiangmai/PhysiMind/releases/download/v0.1.0/PhysiMind-0.1.0-android.apk",
    },
  ],
};

test("the APK is the release's .apk asset, and only one GitHub serves from the app's releases", () => {
  expect(apkOf(RELEASE)).toBe("https://github.com/zuchiangmai/PhysiMind/releases/download/v0.1.0/PhysiMind-0.1.0-android.apk");
  expect(apkOf({ assets: [{ browser_download_url: "https://evil.test/PhysiMind.apk" }] })).toBeNull();
  expect(apkOf({ assets: [] })).toBeNull();
  expect(apkOf(null)).toBeNull();
});

test("looking up the APK gives null when GitHub is down or refuses, so the button opens the release page", async () => {
  expect(await latestApk(async () => new Response(JSON.stringify(RELEASE)))).toMatch(/\.apk$/);
  expect(await latestApk(async () => new Response("{}", { status: 403 }))).toBeNull();
  expect(await latestApk(async () => Promise.reject(new TypeError("offline")))).toBeNull();
  expect(ANDROID_PAGE).toBe("https://github.com/zuchiangmai/PhysiMind/releases/latest");
});
