import { describe, expect, test } from "vitest";
import {
  beginToolLoopBatch,
  createToolLoopGuardState,
  MAX_CONSECUTIVE_IDENTICAL_FAILURES,
  MAX_CONSECUTIVE_SIMILAR_OUTCOMES,
  recordToolLoopOutcome,
} from "../src/tool-loop.ts";

describe("ToolLoopGuardState", () => {
  test("marks stuck after 6 consecutive identical failures regardless of object key order or undefined fields", () => {
    let state = createToolLoopGuardState();
    for (let i = 1; i <= MAX_CONSECUTIVE_IDENTICAL_FAILURES; i++) {
      const args = i % 2 === 1 ? { command: "npm test", cwd: "/workspace", env: undefined } : { cwd: "/workspace", command: "npm test" };
      state = recordToolLoopOutcome(state, {
        name: "bash",
        args,
        output: "Error: missing test script",
        isError: true,
      });
      if (i < MAX_CONSECUTIVE_IDENTICAL_FAILURES) {
        expect(state.stuck).toBe(false);
        expect(state.identicalFailures).toBe(i);
      }
    }
    expect(state.stuck).toBe(true);
    expect(state.identicalFailures).toBe(6);
    expect(state.reason).toBe("identical_failures");
  });

  test("resets failure streak when error output changes, call succeeds, or arguments differ", () => {
    let state = createToolLoopGuardState();
    for (let i = 1; i <= 5; i++) {
      state = recordToolLoopOutcome(state, {
        name: "bash",
        args: { command: "cargo check" },
        output: "error[E0425]: cannot find value `x`",
        isError: true,
      });
    }
    expect(state.identicalFailures).toBe(5);
    expect(state.stuck).toBe(false);

    const changedError = recordToolLoopOutcome(state, {
      name: "bash",
      args: { command: "cargo check" },
      output: "error[E0308]: mismatched types",
      isError: true,
    });
    expect(changedError.identicalFailures).toBe(1);
    expect(changedError.stuck).toBe(false);

    const succeeded = recordToolLoopOutcome(state, {
      name: "bash",
      args: { command: "cargo check" },
      output: "Finished dev profile",
      isError: false,
    });
    expect(succeeded.identicalFailures).toBe(0);
    expect(succeeded.stuck).toBe(false);

    const differentArrayOrder = recordToolLoopOutcome(
      recordToolLoopOutcome(createToolLoopGuardState(), {
        name: "batch",
        args: { items: ["alpha", "beta"] },
        output: "failed",
        isError: true,
      }),
      {
        name: "batch",
        args: { items: ["beta", "alpha"] },
        output: "failed",
        isError: true,
      },
    );
    expect(differentArrayOrder.identicalFailures).toBe(1);
    expect(differentArrayOrder.stuck).toBe(false);
  });

  test("marks stuck after 25 consecutive digit-similar calls returning identical output", () => {
    let state = createToolLoopGuardState();
    for (let i = 1; i <= MAX_CONSECUTIVE_SIMILAR_OUTCOMES; i++) {
      state = recordToolLoopOutcome(state, {
        name: "bash",
        args: { command: `echo noop-${i}`, cwd: "/workspace" },
        output: "",
        isError: false,
      });
      if (i < MAX_CONSECUTIVE_SIMILAR_OUTCOMES) {
        expect(state.stuck).toBe(false);
        expect(state.similarOutcomes).toBe(i);
      }
    }
    expect(state.stuck).toBe(true);
    expect(state.similarOutcomes).toBe(25);
    expect(state.reason).toBe("similar_outcomes");
  });

  test("allows unbounded polling and pagination when tool output changes", () => {
    let state = createToolLoopGuardState();
    for (let step = 1; step <= 60; step++) {
      state = recordToolLoopOutcome(state, {
        name: "bash",
        args: { command: "tail -n 20 build.log" },
        output: `Compiling crate ${step}/60`,
        isError: false,
      });
      expect(state.stuck).toBe(false);
      expect(state.similarOutcomes).toBe(1);
    }

    for (let page = 1; page <= 40; page++) {
      state = recordToolLoopOutcome(state, {
        name: "web_fetch",
        args: { url: `https://example.org/items?page=${page}` },
        output: `Page ${page} results`,
        isError: false,
      });
      expect(state.stuck).toBe(false);
      expect(state.similarOutcomes).toBe(1);
    }
  });

  test("resets similar-outcome counter whenever multi-step wait transitions to a new phase", () => {
    let state = createToolLoopGuardState();
    for (const phase of ["queued", "compiling", "linking"]) {
      for (let poll = 1; poll <= 20; poll++) {
        state = recordToolLoopOutcome(state, {
          name: "bash",
          args: { command: "cat status.txt" },
          output: phase,
          isError: false,
        });
        expect(state.stuck).toBe(false);
      }
    }
    expect(state.similarOutcomes).toBe(20);
  });

  test("resets streak on parallel distinct tool calls while counting parallel identical repeats once per batch", () => {
    let state = createToolLoopGuardState();
    for (let i = 0; i < 5; i++) {
      state = beginToolLoopBatch(state, [{ name: "bash", arguments: { command: "npm test" } }]);
      state = recordToolLoopOutcome(state, {
        name: "bash",
        args: { command: "npm test" },
        output: "FAIL",
        isError: true,
      });
    }
    expect(state.identicalFailures).toBe(5);

    state = beginToolLoopBatch(state, [
      { name: "read", arguments: { path: "src/a.ts" } },
      { name: "read", arguments: { path: "src/b.ts" } },
    ]);
    expect(state.identicalFailures).toBe(0);
    state = recordToolLoopOutcome(state, {
      name: "read",
      args: { path: "src/a.ts" },
      output: "export const a = 1;",
      isError: false,
    });
    state = recordToolLoopOutcome(state, {
      name: "read",
      args: { path: "src/b.ts" },
      output: "export const b = 2;",
      isError: false,
    });
    expect(state.stuck).toBe(false);
    expect(state.similarOutcomes).toBe(0);

    let repeatState = createToolLoopGuardState();
    for (let turn = 1; turn <= 6; turn++) {
      repeatState = beginToolLoopBatch(repeatState, [
        { name: "bash", arguments: { command: "npm test" } },
        { name: "bash", arguments: { command: "npm test" } },
        { name: "bash", arguments: { command: "npm test" } },
      ]);
      for (let c = 0; c < 3; c++) {
        repeatState = recordToolLoopOutcome(repeatState, {
          name: "bash",
          args: { command: "npm test" },
          output: "FAIL",
          isError: true,
        });
      }
      if (turn < 6) {
        expect(repeatState.stuck).toBe(false);
        expect(repeatState.identicalFailures).toBe(turn);
      }
    }
    expect(repeatState.stuck).toBe(true);
    expect(repeatState.identicalFailures).toBe(6);
  });
});
