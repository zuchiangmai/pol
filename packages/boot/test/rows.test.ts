import { expect, test } from "vitest";
import { ConfigError, compose, dump, type Layer, parseLayer } from "../src/index.ts";

const base: Layer = {
  source: "pol-host",
  patches: [
    { op: "insert", row: { id: "svc", name: "@pol/host/registry" } },
    { op: "insert", row: { id: "host", name: "@pol/host/server", config: { port: 4100, dev: false } } },
    { op: "insert", row: { id: "apps", name: "group", group: true, config: [] } },
  ],
};

test("a later layer replaces a row's whole config, and the row remembers both layers", () => {
  const { rows, sources } = compose([base, { source: "pol-dev", patches: [{ op: "config", id: "host", config: { dev: true } }] }]);
  expect(rows.find((r) => r.id === "host")?.config).toEqual({ dev: true });
  expect(sources.get("host")).toEqual(["pol-host", "pol-dev"]);
});

test("rows go into a group, and a group inserted whole brings its rows", () => {
  const { rows, sources } = compose([
    base,
    {
      source: "person",
      patches: [
        { op: "insert", parent: "apps", row: { id: "minutes", name: "@example/minutes" } },
        {
          op: "insert",
          row: { id: "health", name: "group", group: true, isolate: { data: "health" }, config: [{ id: "heart", name: "@example/heart" }] },
        },
        { op: "intercept", id: "heart", intercept: { data: { read: ["health.heart"] } } },
      ],
    },
  ]);
  expect(rows.find((r) => r.id === "apps")?.config).toEqual([{ id: "minutes", name: "@example/minutes" }]);
  expect(sources.get("heart")).toEqual(["person", "person"]);
});

test("a patch for a row no layer inserted is a warning that names its layer", () => {
  const { warnings } = compose([base, { source: "city", patches: [{ op: "disabled", id: "gone", disabled: true }] }]);
  expect(warnings).toEqual(["city: disabled names no row gone"]);
});

test("inserting an id twice, an expression, or a broken row fails loudly", () => {
  expect(() => compose([base, base])).toThrow(/svc is inserted twice/);
  expect(() => compose([base, { source: "x", patches: [{ op: "config", id: "host", config: { port: { __jsExpr: "1 + 1" } } }] }])).toThrow(
    ConfigError,
  );
  expect(() => compose([{ source: "x", patches: [{ op: "insert", row: { id: "a:b", name: "@pol/x" } }] }])).toThrow(/must not contain/);
  expect(() => compose([base, { source: "x", patches: [{ op: "insert", parent: "host", row: { id: "c", name: "@pol/x" } }] }])).toThrow(
    /not a group/,
  );
});

test("dump shows each row, its config and the layers it came from", () => {
  const text = dump(
    compose([
      base,
      {
        source: "pol-dev",
        patches: [
          { op: "config", id: "host", config: { dev: true } },
          { op: "inject", id: "host", inject: ["svc"] },
        ],
      },
    ]),
  );
  expect(text).toContain("host  @pol/host/server  ← pol-host → pol-dev");
  expect(text).toContain('config {"dev":true}');
  expect(text).toContain('inject ["svc"]');
});

test("an inject patch replaces a row's service list and refuses group rows", () => {
  const { rows, sources } = compose([base, { source: "pol-cli", patches: [{ op: "inject", id: "svc", inject: ["nodeStorage", "keys"] }] }]);
  expect(rows.find((r) => r.id === "svc")?.inject).toEqual(["nodeStorage", "keys"]);
  expect(sources.get("svc")).toEqual(["pol-host", "pol-cli"]);
  expect(() => compose([base, { source: "pol-cli", patches: [{ op: "inject", id: "apps", inject: ["nodeStorage"] }] }])).toThrow(
    /apps is a group/,
  );
});

test("a layer read from JSON is checked before it is used", () => {
  expect(parseLayer({ source: "f", patches: [{ op: "disabled", id: "host", disabled: true }] }, "f.json").patches).toHaveLength(1);
  expect(parseLayer({ source: "f", patches: [{ op: "inject", id: "host", inject: ["svc"] }] }, "f.json").patches).toHaveLength(1);
  expect(() => parseLayer({ patches: [] }, "f.json")).toThrow(/a layer is/);
  expect(() => parseLayer({ source: "f", patches: [{ op: "remove", id: "host" }] }, "f.json")).toThrow(/op is insert/);
  expect(() => parseLayer({ source: "f", patches: [{ op: "disabled", id: "host", disabled: "yes" }] }, "f.json")).toThrow(/true or false/);
  expect(() => parseLayer({ source: "f", patches: [{ op: "inject", id: "host", inject: "svc" }] }, "f.json")).toThrow(/array of service/);
  expect(() => parseLayer({ source: "f", patches: [{ op: "inject", id: "host", inject: [123] }] }, "f.json")).toThrow(/array of service/);
});
