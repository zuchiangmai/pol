// @vitest-environment happy-dom

import type { ResolvedFormDef } from "@pol/app-kit";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { FormRenderer } from "../src/form-renderer.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

const SAMPLE_DEF: ResolvedFormDef = {
  id: "space-screen:podcast",
  scope: "space-screen",
  target: "podcast",
  title: "播客室预约筛查",
  open: true,
  custom: false,
  by: "",
  at: 0,
  fields: [
    { id: "rating", kind: "rating", label: "预期时长评分", required: true },
    { id: "title", kind: "text", label: "主题", required: true, placeholder: "输入主题" },
    { id: "notes", kind: "textarea", label: "简介", required: false, placeholder: "补充说明" },
    { id: "format", kind: "select", label: "录制形式", required: true, options: ["单人", "对谈", "圆桌"] },
    { id: "contact", kind: "contact", label: "联系方式", required: true, options: ["WhatsApp", "Telegram", "Email"] },
    { id: "link", kind: "url", label: "参考链接", required: false, placeholder: "https://..." },
  ],
};

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: PropertyDescriptor };
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("FormRenderer", () => {
  test("renders all six field kinds, validates errors, and submits clean normalized answers", async () => {
    const submitted: unknown[] = [];
    const onSubmit = vi.fn(async (answers: unknown) => {
      submitted.push(answers);
    });
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    await act(async () => root.render(<FormRenderer def={SAMPLE_DEF} onSubmit={onSubmit} submitLabel="提交筛查" />));

    const submitBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("提交筛查"));
    expect(submitBtn).toBeDefined();

    await act(async () => submitBtn?.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(box.querySelectorAll(".ui-field-error").length).toBeGreaterThanOrEqual(4);

    const ratingFour = box.querySelector('button[data-field="rating"][data-score="4"]') as HTMLButtonElement | null;
    await act(async () => ratingFour?.click());

    const titleInput = box.querySelector('input[data-field="title"]') as HTMLInputElement;
    const notesInput = box.querySelector('textarea[data-field="notes"]') as HTMLTextAreaElement;
    const formatSelect = box.querySelector('select[data-field="format"]') as HTMLSelectElement;
    const channelSelect = box.querySelector('select[data-field="contact-channel"]') as HTMLSelectElement;
    const contactInput = box.querySelector('input[data-field="contact-value"]') as HTMLInputElement;
    const urlInput = box.querySelector('input[data-field="link"]') as HTMLInputElement;

    await act(async () => {
      setValue(titleInput, "  Chiang Mai AI Soundwalk  ");
      setValue(notesInput, "Need 2 mics");
      setValue(formatSelect, "对谈");
      setValue(channelSelect, "Telegram");
      setValue(contactInput, "  @kai_pod ");
      setValue(urlInput, "https://example.org/show");
    });

    await act(async () => submitBtn?.click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(submitted[0]).toEqual({
      rating: 4,
      title: "Chiang Mai AI Soundwalk",
      notes: "Need 2 mics",
      format: "对谈",
      contact: { channel: "Telegram", value: "@kai_pod" },
      link: "https://example.org/show",
    });

    act(() => root.unmount());
  });

  test("disables controls and renders closed notice when open is false", async () => {
    const onSubmit = vi.fn();
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    await act(async () =>
      root.render(<FormRenderer def={{ ...SAMPLE_DEF, open: false }} onSubmit={onSubmit} closedText="表单已暂停回收" />),
    );

    expect(box.textContent).toContain("表单已暂停回收");
    const submitBtn = box.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    expect(submitBtn?.disabled).toBe(true);
    expect((box.querySelector('input[data-field="title"]') as HTMLInputElement).disabled).toBe(true);

    act(() => root.unmount());
  });

  test("supports controlled embedded mode with hideSubmit for dialog reuse", async () => {
    const updates: Record<string, unknown>[] = [];
    let current: Record<string, unknown> = { format: "单人" };
    const box = document.createElement("div");
    document.body.append(box);
    const root = createRoot(box);
    const draw = () =>
      root.render(
        <FormRenderer
          def={SAMPLE_DEF}
          values={current}
          hideSubmit
          hideHeader
          onValuesChange={(next) => {
            current = { ...next };
            updates.push(current);
          }}
        />,
      );

    await act(async () => draw());
    expect(box.querySelector('button[type="submit"]')).toBeNull();
    expect(box.querySelector(".ui-form-head")).toBeNull();

    await act(async () => {
      (box.querySelector('button[data-field="rating"][data-score="5"]') as HTMLButtonElement).click();
    });
    expect(updates[0]).toMatchObject({ format: "单人", rating: 5 });

    act(() => root.unmount());
  });
});
