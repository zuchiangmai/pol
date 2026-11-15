import { describe, expect, test } from "vitest";
import {
  argsOf,
  changeProblem,
  type Description,
  descriptionProblem,
  type FieldDescription,
  fromJson,
  toJsonSchema,
  valueProblem,
} from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("svc.json");
const example = fromJson(v.valid[0].description) as Description;
const startArgs = (d: Description) => (d.calls.start as { args: FieldDescription }).args;

describe("vectors/svc.json: descriptions", () => {
  for (const c of v.valid) test(c.name, () => expect(descriptionProblem(fromJson(c.description))).toBeUndefined());
  for (const c of v.invalid) test(c.name, () => expect(descriptionProblem(fromJson(c.description))).toBeDefined());
});

describe("vectors/svc.json: inputs against the example's args", () => {
  for (const c of v.inputs) {
    test(`${c.call} ${JSON.stringify(c.input)}${c.why ? ` (${c.why})` : ""}`, () => {
      const problem = valueProblem(argsOf(example, c.call), fromJson(c.input));
      expect(problem === undefined).toBe(c.ok);
    });
  }
});

describe("changing a description", () => {
  const with_ = (f: (d: Description) => void) => {
    const d = structuredClone(example);
    f(d);
    return changeProblem(example, d);
  };
  test("a new call and a new optional field are within bounds", () => {
    expect(
      with_((d) => {
        d.calls.cancel = { doc: "Stops a piece of work." };
        (startArgs(d).fields as Record<string, FieldDescription>).model = { type: "string" };
      }),
    ).toBeUndefined();
  });
  test.each([
    ["a call removed", (d: Description) => delete d.calls.get],
    ["a field's type changed", (d: Description) => ((startArgs(d).fields as Record<string, FieldDescription>).lang = { type: "integer" })],
    ["a name added to req", (d: Description) => (startArgs(d).req = ["ref", "lang"])],
    ["an err word removed", (d: Description) => (d.calls.start = { ...d.calls.start, errs: {} })],
    ["another name", (d: Description) => (d.name = "speech")],
  ])("out of bounds: %s", (_n, f) => expect(with_(f)).toBeDefined());
});

test("JSON Schema for AI, as zumind 0095 lists the mapping", () => {
  expect(toJsonSchema(argsOf(example, "start"))).toEqual({
    type: "object",
    properties: {
      ref: {
        type: "object",
        properties: { $link: { type: "string" } },
        required: ["$link"],
        additionalProperties: false,
        description: "The CID of the recording, a blob the host holds.",
      },
      lang: { type: "string", description: "The language spoken." },
    },
    required: ["ref"],
  });
  expect(toJsonSchema({ type: "list", items: { type: "bytes" } })).toMatchObject({ type: "array", items: { required: ["$bytes"] } });
  expect(toJsonSchema({ type: "any", doc: "anything" })).toEqual({ description: "anything" });
});
