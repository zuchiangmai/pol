import { argsOf, descriptionProblem, type FieldDescription, retOf, valueProblem } from "@pol/zu";
import { expect, test } from "vitest";
import { description } from "../src/svc/agent.ts";
import { description as workflowDescription } from "../src/svc/workflow.ts";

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

test("agent and workflow descriptions remain valid and expose backward-compatible requestId, conflict errs, and receipt calls", () => {
  expect(descriptionProblem(description)).toBeUndefined();
  expect(descriptionProblem(workflowDescription)).toBeUndefined();

  for (const call of ["start", "say", "approve", "stop", "restore", "mail-act"] as const) {
    const args = argsOf(description, call);
    const fields = (args.fields ?? {}) as Record<string, FieldDescription>;
    expect(fields.requestId?.type).toBe("string");
    expect(((args.req as string[] | undefined) ?? []).includes("requestId")).toBe(false);
    const errs = (description.calls[call]?.errs ?? {}) as Record<string, string>;
    expect(errs.conflict).toBe("The requestId was already used with different arguments.");
  }

  const startFields = (argsOf(description, "start").fields ?? {}) as Record<string, FieldDescription>;
  expect(startFields.id?.type).toBe("string");

  const getEvents = ((retOf(description, "get").fields ?? {}) as Record<string, FieldDescription>).events;
  const eventShape = getEvents?.items as FieldDescription | undefined;
  expect(eventShape?.req).toEqual(["seq", "kind", "at", "data"]);
  expect(((eventShape?.fields ?? {}) as Record<string, FieldDescription>).requestId?.type).toBe("string");
  expect(
    valueProblem(retOf(description, "get"), {
      job: "j1",
      state: "done",
      steps: 1,
      tokens: 10,
      events: [
        { seq: 1, kind: "user", at: 100, data: "{}" },
        { seq: 2, kind: "steer", at: 200, data: "{}", requestId: "req-1" },
      ],
    }),
  ).toBeUndefined();

  expect(valueProblem(argsOf(description, "receipt"), { requestId: "req-1" })).toBeUndefined();
  expect(valueProblem(argsOf(description, "receipt"), {})).toBe("input.requestId is missing");
  expect(valueProblem(retOf(description, "receipt"), { found: false })).toBeUndefined();
  expect(
    valueProblem(retOf(description, "receipt"), {
      found: true,
      operation: "say",
      job: "j1",
      state: "running",
      seq: 3,
      createdAt: 1_000,
    }),
  ).toBeUndefined();

  for (const call of ["commission", "act"] as const) {
    const errs = (workflowDescription.calls[call]?.errs ?? {}) as Record<string, string>;
    expect(errs.conflict).toBe("The requestId was already used with different arguments.");
  }
  expect(valueProblem(argsOf(workflowDescription, "receipt"), { requestId: "req-wf-1" })).toBeUndefined();
  expect(valueProblem(retOf(workflowDescription, "receipt"), { found: false })).toBeUndefined();
});
