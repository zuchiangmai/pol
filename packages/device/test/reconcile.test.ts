import { type Description, descriptionCid } from "@pol/zu";
import { expect, test } from "vitest";
import { reconcile } from "../src/index.ts";

function spec(name: string, doc?: string) {
  const d: Description = { $type: "svc", v: 1, name, ...(doc ? { doc } : {}), calls: { say: {} } };
  return descriptionCid(d);
}

test("services the host lists are added, services it no longer lists are dropped", () => {
  const bridged = new Map([
    ["echo", spec("echo")],
    ["stt", spec("stt")],
  ]);
  expect(reconcile(bridged, { echo: spec("echo"), llm: spec("llm") })).toEqual({ add: ["llm"], drop: ["stt"] });
});

test("a service listed under a new description is left as it is", () => {
  const bridged = new Map([["stt", spec("stt")]]);
  const changed = spec("stt", "Turns a recording of speech into text, in more languages.");
  expect(changed.equals(spec("stt"))).toBe(false);
  expect(reconcile(bridged, { stt: changed })).toEqual({ add: [], drop: [] });
});

test("reconcile drops a bridged service the host no longer lists whatever its name", () => {
  expect(reconcile(new Map([["constructor", spec("constructor")]]), {}).drop).toEqual(["constructor"]);
});
