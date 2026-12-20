import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { GeneratedCard, GeneratedField, type GeneratedFieldSpec, generatedFieldValid, SecretControl } from "../src/generative.tsx";

const slots = {
  type: "slots",
  label: "Choose a time",
  required: true,
  options: [
    { value: "am", label: "10:00", detail: "Full", disabled: true },
    { value: "pm", label: "14:00", detail: "Two left" },
  ],
} as const;

test("only an enabled option is valid, including after availability changes", () => {
  for (const type of ["cards", "slots", "select"] as const) {
    const field = { ...slots, type };
    expect(generatedFieldValid(field, "am")).toBe(false);
    expect(generatedFieldValid(field, "pm")).toBe(true);
    expect(generatedFieldValid(field, "other")).toBe(false);
    expect(generatedFieldValid(field, "")).toBe(false);
  }
});

test("a reservation cannot exceed the remaining capacity or claim fractional seats", () => {
  const field: GeneratedFieldSpec = { type: "stepper", label: "Seats", min: 1, max: 4, required: true };
  for (const v of [0, 2.5, Number.NaN, 5, "3", undefined]) expect(generatedFieldValid(field, v)).toBe(false);
  for (const v of [1, 4]) expect(generatedFieldValid(field, v)).toBe(true);
});

test("community styles leave action data, field semantics and escaping intact", () => {
  const card = (theme: string) =>
    renderToStaticMarkup(
      <div data-generated-theme={theme}>
        <GeneratedCard state="working" kind="approval">
          <GeneratedField field={slots} value="pm" onChange={() => {}} />
          <GeneratedField field={{ type: "readonly", label: "Event" }} value="<script>Demo</script>" onChange={() => {}} />
        </GeneratedCard>
      </div>,
    );
  const html = card("standard");
  expect(html.replace("standard", "garden")).toBe(card("garden"));
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("disabled");
  expect(html).not.toContain("<script>");
  expect(html).toContain("checked");
});

test("a secret has no named submission field or serializable default", () => {
  const form = renderToStaticMarkup(
    <SecretControl label="Key" disabled={false} invalidMessage="Check key" validate={() => false} submit={async () => {}}>
      <button type="submit">Save</button>
    </SecretControl>,
  );
  expect(form).toContain('type="password"');
  expect(form).not.toMatch(/name=|value=|action=/);
});
