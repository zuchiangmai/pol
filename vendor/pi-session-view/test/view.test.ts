// From agents `examples/next/harnesses/pi/src/tests/view.test.ts`; README.md lists the changes.
import type { TranscriptView } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { projectView } from "../src/index.ts";

describe("the session view", () => {
  it("keeps a parked tool call, marked as parked", () => {
    const view = projectView({
      items: [],
      docs: {
        "pi.live": {
          run: {},
          tools: [
            { callId: "a", name: "ask_person", status: "sleeping" },
            { callId: "b", name: "search", status: "running", output: "…" },
            { callId: "c", name: "done_tool", status: "done" }
          ]
        }
      }
    } as unknown as TranscriptView);
    expect(view.tools).toEqual([
      { callId: "a", name: "ask_person", output: "", parked: true },
      { callId: "b", name: "search", output: "…", parked: false }
    ]);
  });
});
