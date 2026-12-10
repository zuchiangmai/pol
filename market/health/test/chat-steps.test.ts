import { describe, expect, it } from "vitest";
import { addStep, type StepRow } from "../src/client/chat/chat-run.ts";
import type { Step } from "../src/client/lib/ai/protocol.ts";

const fold = (steps: Step[]): StepRow[] => steps.reduce<StepRow[]>(addStep, []);

describe("verification steps as shown", () => {
  it("keeps a node's failure when its later checks pass", () => {
    const [row] = fold([
      { id: "up-0", status: "fail", detail: "session id", node: "n1" },
      { id: "up-0", status: "pass", detail: "verifier", node: "n1" },
      { id: "up-0", status: "pass", detail: "expiry", node: "n1" },
    ]);
    expect(row?.status).toBe("fail");
    expect(row?.byNode).toEqual({ n1: "fail" });
    expect(row?.detail).toBe("session id");
  });

  it("keeps a failure next to a skip for the same check", () => {
    const [row] = fold([
      { id: "up-5", status: "fail", detail: "nonce", node: "n1" },
      { id: "up-5", status: "skip", detail: "unavailable", node: "n1" },
    ]);
    expect(row?.status).toBe("fail");
  });

  it("starts over when a step runs again", () => {
    const [row] = fold([
      { id: "nodes", status: "run", detail: "a" },
      { id: "nodes", status: "fail", detail: "a" },
      { id: "nodes", status: "run", detail: "b" },
      { id: "nodes", status: "pass", detail: "b" },
    ]);
    expect(row?.status).toBe("pass");
  });

  it("keeps a note a note", () => {
    const [row] = fold([
      { id: "up-5", status: "info", node: "n1" },
      { id: "up-5", status: "info", node: "n2" },
    ]);
    expect(row?.status).toBe("info");
  });
});
