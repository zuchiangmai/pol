import { expect, test } from "vitest";
import { ANDROID_PAGE, apkOf, appPageOf, latestApk, sentToApp, webPageOf } from "../src/client/get-app.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

test("on a phone, the seca mBCA Pro, VALD ForceDecks and power bike pages are sent to the app's download page, unless asked to stay on the web", () => {
  expect(sentToApp("s/seca-mbca-01", "", IPHONE, false)).toBe("seca-mbca-01");
  expect(sentToApp("s/forcedecks-01/", "", ANDROID, false)).toBe("forcedecks-01");
  expect(sentToApp("s/kickr-01", "", IPHONE, false)).toBe("kickr-01");
  expect(sentToApp("s/forcedecks-01", "?web=1", IPHONE, false)).toBeNull();
  expect(sentToApp("s/kickr-01", "?web=1", ANDROID, false)).toBeNull();
  expect(sentToApp("room/kickr-01", "", IPHONE, false)).toBeNull();
  expect(sentToApp("d/seca-mbca-01", "", IPHONE, false)).toBeNull();
  expect(sentToApp("", "", IPHONE, false)).toBeNull();
});

test("a computer's browser goes straight to the test page", () => {
  expect(sentToApp("s/seca-mbca-01", "", MAC, false)).toBeNull();
  expect(sentToApp("s/kickr-01", "", WINDOWS, false)).toBeNull();
});

test("a phone that chose not to be shown the app again stays on the web", () => {
  expect(sentToApp("s/seca-mbca-01", "", IPHONE, true)).toBeNull();
  expect(sentToApp("s/kickr-01", "", ANDROID, true)).toBeNull();
});

test("the download page and the way back keep the path the page lives under", () => {
  expect(appPageOf("/health/s/seca-mbca-01", "seca-mbca-01")).toBe("/health/app?from=seca-mbca-01");
  expect(appPageOf("/health/s/forcedecks-01/", "forcedecks-01")).toBe("/health/app?from=forcedecks-01");
  expect(webPageOf("/health/app", "forcedecks-01")).toBe("/health/s/forcedecks-01?web=1");
  expect(
    sentToApp("s/forcedecks-01", new URL(webPageOf("/health/app", "forcedecks-01"), "https://x.test").search, IPHONE, false),
  ).toBeNull();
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
