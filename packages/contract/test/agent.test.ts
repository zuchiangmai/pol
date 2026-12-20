import { argsOf, type FieldDescription, retOf, valueProblem } from "@pol/zu";
import { expect, test } from "vitest";
import { description } from "../src/svc/agent.ts";

test("agent service contract omits retired handoff RPC and tainted fields", () => {
  expect("handoff" in description.calls).toBe(false);

  const startFields = (argsOf(description, "start").fields ?? {}) as Record<string, FieldDescription>;
  expect("tainted" in startFields).toBe(false);

  const getFields = (retOf(description, "get").fields ?? {}) as Record<string, FieldDescription>;
  expect("tainted" in getFields).toBe(false);

  const memoryShape = ((retOf(description, "memory-save").fields ?? {}) as Record<string, FieldDescription>).memory;
  expect(memoryShape?.req).toEqual(["id", "bot", "topic", "text", "updatedAt"]);
  expect("tainted" in ((memoryShape?.fields ?? {}) as Record<string, FieldDescription>)).toBe(false);

  expect(
    valueProblem(retOf(description, "memory-list"), {
      memories: [{ id: "m1", bot: "writer", topic: "style", text: "Concise", updatedAt: 1_000 }],
    }),
  ).toBeUndefined();
});
