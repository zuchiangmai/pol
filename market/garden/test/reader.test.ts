// @vitest-environment happy-dom

import { afterEach, expect, test, vi } from "vitest";
import { transformStaticPageHtml } from "../src/static-baker.ts";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("transformStaticPageHtml injects Studio inline-edit bridge only in preview mode and strips edit markers in production", () => {
  const src = `<!doctype html><html><head><style>:root{--lib-bg:#0b191e;--lib-font:Georgia;--lib-head:serif}body{background:var(--lib-bg);font-family:var(--lib-font)}h1{font-family:var(--lib-head)}</style></head><body><h1 data-bind="profile.name">Lin</h1><p>Quiet notes</p></body></html>`;
  const preview = transformStaticPageHtml(src, { "txt-p-1": "Edited notes" }, { preview: true, subpage: false });
  expect(preview).toContain('data-garden-studio="1"');
  expect(preview).toContain('contenteditable="plaintext-only"');
  expect(preview).toContain("Edited notes");

  const prod = transformStaticPageHtml(src, { "txt-p-1": "Edited notes" }, { preview: false, subpage: false });
  expect(prod).not.toContain("data-garden-studio");
  expect(prod).not.toContain("contenteditable");
  expect(prod).not.toContain("data-bind");
  expect(prod).toContain("Edited notes");
});
