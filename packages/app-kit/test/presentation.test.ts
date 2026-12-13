import { expect, test } from "vitest";
import { googleSlidesShortcut, presentationFile, presentationLink, presentationMime } from "../src/kinds/presentation.ts";

test.each([
  ["https://docs.google.com/presentation/d/abc123/edit#slide=id.g1", "google-slides"],
  ["https://docs.google.com/presentation/u/0/d/abc-123/view", "google-slides"],
  ["https://docs.google.com/presentation/d/e/xyz/pub?start=false", "google-slides"],
  ["https://gamma.app/docs/intro-abc123?mode=doc", "gamma"],
  ["https://gamma.app/embed/abc123", "gamma"],
  ["https://www.icloud.com/keynote/abc123#Talk", "keynote"],
  ["https://www.icloud.com/#keynote/abc123", "keynote"],
  ["https://drive.google.com/drive/folders/abc123", undefined],
  ["https://docs.google.com/document/d/abc123/edit", undefined],
  ["https://docs.google.com.example.org/presentation/d/abc", undefined],
  ["https://gamma.app/help", undefined],
  ["https://example.org@gamma.app/docs/abc", undefined],
  ["http://www.icloud.com/keynote/abc", undefined],
])("recognizes presentation link %s", (url, format) => {
  expect(presentationLink(url ?? "")).toBe(format);
});

test("recognizes filename and platform MIME hints without conflating uploads with share links", () => {
  expect(presentationFile({ name: "Talk.PPTX", type: "application/vnd.ms-powerpoint" })).toBe("pptx");
  expect(presentationFile({ type: "application/vnd.apple.keynote" })).toBe("key");
  expect(presentationFile({ type: "application/vnd.google-apps.presentation" })).toBe("gslides");
  expect(presentationFile({ type: "application/pdf; charset=binary" })).toBe("pdf");
  expect(presentationFile({ type: "application/octet-stream", name: "Talk.ppt" })).toBe("ppt");
  expect(presentationFile({ name: "talk.key.zip" })).toBeUndefined();
  expect(presentationFile({ type: presentationMime("key") })).toBe("key");
});

test("Google shortcuts only yield a presentation address, never private file details", () => {
  const shortcut = (data: object) => googleSlidesShortcut(new TextEncoder().encode(JSON.stringify(data)));
  expect(shortcut({ doc_id: "test-id", email: "internal", resource_key: "discard" })).toBe(
    "https://docs.google.com/presentation/d/test-id/edit",
  );
  expect(shortcut({ url: "https://docs.google.com/presentation/d/test-id/edit?usp=sharing" })).toBe(
    "https://docs.google.com/presentation/d/test-id/edit",
  );
  expect(shortcut({ url: "https://drive.google.com/drive/folders/abc" })).toBeUndefined();
  expect(shortcut({ doc_id: "path/invalid" })).toBeUndefined();
  expect(shortcut({ url: "https://example.org/not-a-deck" })).toBeUndefined();
});
