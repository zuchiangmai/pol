import { expect, test } from "vitest";
import { call, mountPhase2, say, toolResults } from "./phase2.ts";

const JOIN = `
const { events } = await tools.events_list({});
const { items } = await tools.archive_index({});
const covered = new Set(items.map((item) => item.event));
return events.filter((event) => !covered.has(event.id)).map((event) => event.title);
`;

test("one run_code step joins two plugins in process, with no cloud computer and a compact answer", async () => {
  const h = mountPhase2({
    turns: [() => call("c1", "run_code", { code: JOIN }), () => say("Garden day and River clean-up have no article yet.")],
  });
  const { job } = await h.client.call("start", { scope: "self", ask: "Which events have no archive article?" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  expect(got.trace).toMatchObject({ vmAcquired: false, vmUsedMs: 0, toolCalls: 1 });
  expect(h.acquire).not.toHaveBeenCalled();
  expect(h.plugin.calls).toEqual(["events_list", "archive_index"]);
  const [result] = toolResults(got.events);
  expect(result).toMatchObject({ tool: "run_code", status: "ok", raw: { value: ["Garden day", "River clean-up"] } });
  expect(String(result?.output)).toContain('Result: ["Garden day","River clean-up"]');
  expect(String(result?.output)).toContain("events_list ok, archive_index ok");
  expect(got.steps).toBe(2);
  const offered = h.seen[0]?.tools?.find((tool) => tool.function.name === "run_code");
  expect(h.seen[0]?.tools?.map((tool) => tool.function.name)).toContain("sandbox_run");
  expect(offered?.function.description).toContain("tools.events_list");
  expect(offered?.function.description).toContain("tools.archive_index");
  expect(offered?.function.description).not.toContain("board_post");
});

test.each([
  ["an endless loop", "while (true) {}", /stopped \(timeout\)/],
  ["reading the host environment", "return process.env.DEEPSEEK_API_KEY;", /ReferenceError/],
  ["calling a write tool", "return await tools.board_post({ text: 'spam' });", /TypeError/],
  ["importing node modules", "const fs = await import('node:fs'); return fs.readFileSync('/etc/passwd', 'utf8');", /stopped \(script\)/],
])("a program that tries %s is stopped cleanly and changes nothing", async (_name, code, reason) => {
  const h = mountPhase2({
    turns: [() => call("c1", "run_code", { code }), () => say("That did not work.")],
    config: { codeModeTimeoutMs: 300 },
  });
  const { job } = await h.client.call("start", { scope: "self", ask: "Try it" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(got.state).toBe("done");
  const [result] = toolResults(got.events);
  expect(result).toMatchObject({ tool: "run_code", status: "denied" });
  expect(String(result?.output)).toMatch(reason);
  expect(h.plugin.posted).toEqual([]);
  expect(h.acquire).not.toHaveBeenCalled();
});

test("Code Mode stays off until the city turns it on", async () => {
  const h = mountPhase2({ turns: [() => call("c1", "run_code", { code: JOIN }), () => say("No.")], config: { codeMode: false } });
  const { job } = await h.client.call("start", { scope: "self", ask: "Join them" });
  await h.engine.idle();
  const got = await h.client.call("get", { job });
  expect(h.seen[0]?.tools?.map((tool) => tool.function.name)).not.toContain("run_code");
  expect(toolResults(got.events)[0]).toMatchObject({ tool: "run_code", status: "denied" });
  expect(h.plugin.calls).toEqual([]);
});
