// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { EmptyState, PageSkeleton, SectionSkeleton } from "../src/page-state.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

test("PageSkeleton renders silent structural placeholders with status semantics and no visible loading text", () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<PageSkeleton variant="workbench" label="大使馆" />));

  const skel = box.querySelector(".ui-skel.ui-skel-workbench");
  expect(skel).not.toBeNull();
  expect(skel?.getAttribute("role")).toBe("status");
  expect(skel?.getAttribute("aria-busy")).toBe("true");
  expect(skel?.getAttribute("aria-label")).toBe("大使馆");
  expect(skel?.textContent).toBe("");
  expect(box.querySelector(".ui-skel-rail")).not.toBeNull();
  expect(box.querySelectorAll(".ui-skel-stats .ui-skel-card")).toHaveLength(2);

  act(() => root.unmount());
});

test("EmptyState renders centered card with title, description, and action", () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() =>
    root.render(
      <EmptyState
        title="仅协调者和邀请人可访问"
        description={<p>请使用管城账号登录。</p>}
        action={<button type="button">返回桌面</button>}
      />,
    ),
  );

  expect(box.querySelector(".ui-empty-title")?.textContent).toBe("仅协调者和邀请人可访问");
  expect(box.querySelector(".ui-empty-desc")?.textContent).toBe("请使用管城账号登录。");
  expect(box.querySelector(".ui-empty-acts button")?.textContent).toBe("返回桌面");

  act(() => root.unmount());
});

test("SectionSkeleton renders slot-local placeholders for rows, cards, gallery, and reader variants", () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);

  act(() => root.render(<SectionSkeleton variant="rows" rows={4} label="列表" />));
  const rowsSkel = box.querySelector(".ui-sec-skel.ui-sec-skel-rows");
  expect(rowsSkel?.getAttribute("role")).toBe("status");
  expect(rowsSkel?.getAttribute("aria-busy")).toBe("true");
  expect(rowsSkel?.getAttribute("aria-label")).toBe("列表");
  expect(rowsSkel?.textContent).toBe("");
  expect(box.querySelectorAll(".ui-sec-skel-list .ui-skel-row")).toHaveLength(4);

  act(() => root.render(<SectionSkeleton variant="cards" rows={2} />));
  expect(box.querySelectorAll(".ui-sec-skel-card-grid .ui-skel-card")).toHaveLength(2);

  act(() => root.render(<SectionSkeleton variant="gallery" rows={3} />));
  expect(box.querySelectorAll(".ui-sec-skel-gallery .ui-skel-vitrine")).toHaveLength(3);

  act(() => root.render(<SectionSkeleton variant="reader" rows={3} />));
  expect(box.querySelectorAll(".ui-sec-skel-prose .ui-skel-line")).toHaveLength(4);

  act(() => root.unmount());
});
