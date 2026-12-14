import { beforeAll, expect, test } from "vitest";
import { sentence } from "../src/said/index.ts";
import { applyLanguages, domain } from "../src/words.ts";

beforeAll(async () => {
  await applyLanguages(["en"]);
});

test("Garden's sheet after publishing and its card's fields have English words", () => {
  const t = domain("garden");
  expect([t("Published"), t("Card"), t("Name"), t("Bio")]).toEqual(["Published", "Card", "Name", "Bio"]);
});

test("Post counts an English post against X's 280, not the 140 Chinese characters", () => {
  expect(domain("post")("{weight}/280 characters", { n: 68, weight: 136 })).toBe("136/280 characters");
  expect(domain("post")("Post {n} is over X’s character limit ({weight}/280).", { n: 2, used: 150, weight: 300 })).toBe(
    "Post 2 is over X’s character limit (300/280).",
  );
});

test("the new-event form names its Visibility control by the words it shows", () => {
  expect(domain("events")("Visibility")).toBe("Visibility");
  expect(domain("events")("Hosts")).toBe("Hosts");
  expect(domain("events")("Add Host")).toBe("Add Host");
  expect(domain("events")("Settings")).toBe("Settings");
  expect(domain("events")("Hosted by {name}", { name: "Ada" })).toBe("Hosted by Ada");
  expect(domain("curate")("Add Host")).toBe("Add Host");
});

test("Live sealing sheet and Archive report view resolve English translations", () => {
  const tl = domain("live");
  const ta = domain("archive");
  expect([tl("Live Discussion"), tl("Draft Summary")]).toEqual(["Live Discussion", "Draft Summary"]);
  expect([ta("Live"), ta("{people} participated · {says} thoughts", { people: 12, says: 5 }), ta("{n} more thoughts", { n: 3 })]).toEqual([
    "Live",
    "12 participated · 5 thoughts",
    "3 more thoughts",
  ]);
  expect([
    ta("Video"),
    ta("Videos", { $ctx: "View: filter by kind, all items of this kind" }),
    ta("Only images, videos, PDF and PPTX are supported."),
  ]).toEqual(["Video", "Videos", "Only images, videos, PDF and PPTX are supported."]);
});

test("Facebook Page publishing, Embassy keys, and Services labels resolve English translations", () => {
  const tp = domain("post");
  const te = domain("embassy");
  const ts = domain("pol-services");
  expect([
    tp("Combines posts into one Page update · up to 10 images"),
    tp("{n} more images included.", { n: 3 }),
    tp("Once a Facebook Page you manage is connected, choose Publish or Schedule to post updates with images, and manage comments here."),
    te("Residents connect Facebook Pages and publish posts", { $ctx: "City key: what the Facebook app's ID and secret do for this city" }),
    ts("Connect a Facebook Page to post updates, schedule and manage comments"),
  ]).toEqual([
    "Combines posts into one Page update · up to 10 images",
    "3 more images included.",
    "Once a Facebook Page you manage is connected, choose Publish or Schedule to post updates with images, and manage comments here.",
    "Residents connect Facebook Pages and publish posts",
    "Connect a Facebook Page to post updates, schedule and manage comments",
  ]);
});

test("Post image cropping sheet strings resolve English translations", () => {
  const tp = domain("post");
  expect([
    tp("Crop"),
    tp("Crop image"),
    tp("Free"),
    tp("1:1 Square"),
    tp("9:16 Story"),
    tp("Apply to all platforms"),
    tp("Only {name} preview", { name: "Instagram" }),
    tp("Cropped and applied to all platforms"),
    tp("Cropped and updated {name} preview", { name: "X" }),
    tp("Restored original image for {name}", { name: "Facebook" }),
    tp("Output {w} × {h}", { w: 1080, h: 1350 }),
  ]).toEqual([
    "Crop",
    "Crop image",
    "Free",
    "1:1 Square",
    "9:16 Story",
    "Apply to all platforms",
    "Only Instagram preview",
    "Cropped and applied to all platforms",
    "Cropped and updated X preview",
    "Restored original image for Facebook",
    "Output 1080 × 1350",
  ]);
});

test("Podcast video extraction and transcript editor labels resolve English translations", () => {
  const t = domain("podcast");
  expect([
    t("Transcript"),
    t("Transcribe"),
    t("Fix text only without changing audio"),
    t("Cross out and skip audio while keeping text visible"),
    t("Extracting audio… {p}%", { p: 42 }),
    t("Audio will be extracted automatically as a lightweight track. The original video isn’t kept on this device."),
    t("This video has no audio track."),
  ]).toEqual([
    "Transcript",
    "Transcribe",
    "Fix text only without changing audio",
    "Cross out and skip audio while keeping text visible",
    "Extracting audio… 42%",
    "Audio will be extracted automatically as a lightweight track. The original video isn’t kept on this device.",
    "This video has no audio track.",
  ]);
});

test("Delegated social account sharing and X account-switch hint resolve English translations", () => {
  const tp = domain("post");
  const te = domain("embassy");
  expect([
    tp("Delegated Accounts"),
    tp("Delegated"),
    tp("Sharing"),
    tp("Share with city team"),
    tp("Only the account holder can connect or disconnect this account."),
    tp("Manage in Embassy"),
    te("One-Time Connect Link"),
    te("Permissions"),
  ]).toEqual([
    "Delegated Accounts",
    "Delegated",
    "Sharing",
    "Share with city team",
    "Only the account holder can connect or disconnect this account.",
    "Manage in Embassy",
    "One-Time Connect Link",
    "Permissions",
  ]);
});

test("Kernel Service.about titles/summaries, object-layer errors, and Echo fallback labels resolve in English", () => {
  const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;
  const tOs = domain("os");
  const tEcho = domain("echo");

  const aboutStrings = [
    tOs("日志"),
    tOs("Slots"),
    tOs("The places on a page where apps put their content"),
    tOs("Renderer"),
    tOs("Slot registry and React renderer."),
    tOs("Nearby"),
    tOs("Finds devices on the same network or nearby and transfers with end-to-end encryption"),
    tOs("App Roster"),
    tOs("Syncs which apps you installed, removed, or disabled across your devices."),
    tOs("Host Bridge"),
    tOs("Identity Registration"),
    tOs("Back"),
  ];
  for (const s of aboutStrings) {
    expect(HAN.test(s)).toBe(false);
  }

  const errorSentences = [
    sentence("pol-vault", "Local data bundle is corrupted."),
    sentence("pol-vault", "CAR archive verification failed: {why}", { why: "Invalid record header format." }),
    sentence("pol-vault", "Vault archive manifest version {v} is not supported.", { v: 9 }),
    sentence(
      "pol-vault",
      "Cannot decrypt local space “{space}” with the current identity key (it may have been sealed by another identity).",
      { space: "post/draft" },
    ),
    sentence("pol-vault", "Local space “{space}” is not enabled on this device.", { space: "health/body" }),
    sentence("pol-vault", "No identity is unlocked on this device."),
    sentence("log", "This file uses format version {v}; only version {supported} is supported.", { v: 9, supported: 1 }),
    sentence("log", "Recorded digest does not match the content."),
    sentence("log", "Signature verification failed."),
    sentence("local", "Too many devices on this network are using Nearby right now. Try again shortly."),
    sentence("local", "Transfers are limited to 64 MB at a time."),
    sentence("os", "File is too large (up to {mb} MB).", { mb: 25 }),
    sentence("os", "An app can only write records to its current city."),
    sentence("archive", "Couldn’t create the layout. Try again."),
    sentence("archive", "Couldn’t read the request."),
    sentence("os", "Requires the “{service}” service from this city.", { service: "Files" }),
  ];
  for (const s of errorSentences) {
    expect(HAN.test(s)).toBe(false);
  }

  const echoStrings = [
    tEcho("阶段"),
    tEcho("现场录音"),
    tEcho("档案收录"),
    tEcho("档案文件"),
    tEcho("档案讨论"),
    tEcho("花园长文"),
    tEcho("{date} Discussion", { date: "11.20" }),
    tEcho("{n, plural, one {# mention} other {# mentions}} collected on {date}", { $ctx: "step summary, total", date: "11.20", n: 4 }),
    tEcho("现场共鸣与正向支持"),
    tEcho("不同立场质疑与批评"),
  ];
  for (const s of echoStrings) {
    expect(HAN.test(s)).toBe(false);
  }
});
