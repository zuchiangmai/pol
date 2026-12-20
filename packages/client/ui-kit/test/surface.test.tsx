import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { applySurface, GeneratedSurface, POL_CATALOG, readActivity, reportActivity, surfaceAction } from "../src/generative.tsx";

const rows = [
  { label: "Garden", value: 8, detail: "Outside" },
  { label: "Hall", value: 12 },
];
const activity = reportActivity("draft", { kind: "comparison", rows, unit: "seats" });
const surface = () => {
  const s = readActivity(activity, "draft");
  if (!s) throw new Error("Expected report");
  return s;
};
test("a report binds updates, swaps one control, and drops the whole surface on deletion", () => {
  const before = surface();
  const after = applySurface(before, {
    version: "1.0",
    updateDataModel: { surfaceId: "draft", path: "/rows", value: [{ label: "Hall", value: 11 }] },
  });
  if (!after) throw new Error("missing");
  expect(after.components.get("view")).toBe(before.components.get("view"));
  const chart = applySurface(after, {
    version: "1.0",
    updateComponents: {
      surfaceId: "draft",
      components: [{ component: "BarChart", id: "view", rows: { "@path": "/rows" }, unit: "seats" }],
    },
  });
  if (!chart) throw new Error("missing");
  const html = renderToStaticMarkup(<GeneratedSurface surface={chart} />);
  expect(html).toContain("11");
  expect(html).not.toContain("Garden");
  expect(applySurface(chart, { version: "1.0", deleteSurface: { surfaceId: "draft" } })).toBeUndefined();
  expect(surfaceAction(chart, "view", "Hall").action.context).toEqual({ selection: "Hall" });
  expect(() => surfaceAction(chart, "view", "Garden")).toThrow();
});
test("reject unknown catalogs, components, scriptable attributes, cycles, bad pointers, and cross-card replacement", () => {
  expect(readActivity(activity, "other")).toBeUndefined();
  for (const component of [
    { id: "root", component: "Script" },
    { id: "root", component: "Column", children: ["root"] },
    { id: "root", component: "Text", text: "ok", onClick: "submit" },
    { id: "root", component: "Text", text: { "@path": "/__proto__" } },
  ]) {
    expect(() =>
      applySurface(undefined, { version: "1.0", createSurface: { catalogId: POL_CATALOG, surfaceId: "p", components: [component] } }),
    ).toThrow();
  }
  const s = surface();
  expect(() => applySurface(s, { version: "1.0", updateDataModel: { surfaceId: "wrong", value: 2, path: "/x" } })).toThrow();
  expect(() => applySurface(s, { version: "1.0", createSurface: { surfaceId: "draft", catalogId: POL_CATALOG } })).toThrow();
  expect(() => applySurface(undefined, { version: "1.0", createSurface: { surfaceId: "draft", catalogId: "unknown" } })).toThrow();
  expect(reportActivity("x", { kind: "chart", rows: [{ label: "Room", value: -1 }] })).toBeUndefined();
});

test("bound slot choices emit only enabled options from this control", () => {
  const s = applySurface(undefined, {
    version: "1.0",
    createSurface: {
      surfaceId: "book",
      catalogId: POL_CATALOG,
      components: [
        {
          id: "root",
          component: "Choices",
          style: "slots",
          label: "Time",
          value: { "@path": "/selection" },
          options: [
            { value: "am", label: "Morning", disabled: true },
            { value: "pm", label: "Afternoon" },
          ],
        },
      ],
      dataModel: { selection: "pm" },
    },
  });
  if (!s) throw new Error("missing choices");
  const html = renderToStaticMarkup(<GeneratedSurface surface={s} />);
  expect(html).toContain("Afternoon");
  expect(html).toContain("checked");
  expect(surfaceAction(s, "root", "pm").action.context.selection).toBe("pm");
  expect(() => surfaceAction(s, "root", "am")).toThrow();
  expect(() => surfaceAction(s, "root", "other")).toThrow();
  expect(() => surfaceAction(s, "unknown", "pm")).toThrow();
});
