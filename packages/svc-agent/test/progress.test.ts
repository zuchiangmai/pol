import type { RoutedChatMessage } from "@pol/svc-kit";
import { expect, test } from "vitest";
import { toolProgress } from "../src/progress.ts";

function round(id: string, key = "a", output = "ready"): RoutedChatMessage[] {
  return [
    {
      role: "assistant",
      content: `looking up ${id}`,
      tool_calls: [{ id, type: "function", function: { name: "pol_get_record", arguments: JSON.stringify({ key }) } }],
    },
    { role: "tool", tool_call_id: id, content: output },
  ];
}
test("watch complete calls and results, independently of generated IDs", () => {
  const same = [...round("one"), ...round("two")];
  expect(toolProgress(same)).toBe("redirect");
  expect(toolProgress([...same, ...round("three")])).toBe("stop");
  expect(toolProgress([...same, ...round("three", "b")])).toBe("continue");
  expect(toolProgress([...same, ...round("three", "a", "changed")])).toBe("continue");
  expect(toolProgress([...same, { role: "user", content: "Check again" }, ...round("three")])).toBe("continue");
  expect(toolProgress([...same, { role: "tool", tool_call_id: "bad", content: "ready" }])).toBe("continue");
});
test("identical two- and three-round cycles are bounded, while a new page or changing status is progress", () => {
  for (const size of [2, 3]) {
    const cycle = Array.from({ length: size }, (_, i) => round(String(i), `page${i}`)).flat();
    expect(toolProgress([...cycle, ...cycle])).toBe("redirect");
    expect(toolProgress([...cycle, ...cycle, ...cycle])).toBe("stop");
    expect(toolProgress([...cycle, ...cycle, ...round("fresh", "page0", "new")])).toBe("continue");
  }
});
