import { expect, test } from "vitest";
import { ANDROID_PAGE, apkOf, latestApk, webPageOf } from "../src/client/get-app.ts";

test("an old download link for a device goes back to that device's page", () => {
  expect(webPageOf("/health/app", "forcedecks-01")).toBe("/health/s/forcedecks-01");
  expect(webPageOf("/health/app/", "kickr-01")).toBe("/health/s/kickr-01");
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
