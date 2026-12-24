// @vitest-environment happy-dom

import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { createAiClient } from "../src/client/ai/ai-client.ts";
import { AiSteps } from "../src/client/ai/ai-steps.tsx";
import { addStep, type StepRow } from "../src/client/chat/chat-run.ts";
import type { AiRequest, Step } from "../src/client/lib/ai/protocol.ts";

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
});

function Harness({ feed, folded = false }: { feed: (push: (s: Step) => void) => void; folded?: boolean }) {
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [started] = useState(() => Date.now());
  useEffect(() => feed((s) => setSteps((list) => addStep(list, s))), [feed]);
  return <AiSteps steps={steps} started={started} folded={folded} />;
}

function draw(folded = false) {
  let push: (s: Step) => void = () => {};
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() =>
    root.render(
      <Harness
        folded={folded}
        feed={(p) => {
          push = p;
        }}
      />,
    ),
  );
  return { box, feed: (list: Step[]) => act(() => list.forEach(push)) };
}

const STEPS: Step[] = [
  { id: "attest", status: "run", detail: "nonce 0123456789abcdef…" },
  { id: "id-1", status: "pass" },
  { id: "attest", status: "pass" },
  { id: "up-5", status: "run", node: "aaaa" },
  { id: "up-5", status: "pass", node: "aaaa" },
  { id: "up-5", status: "skip", node: "bbbb" },
  { id: "seal", status: "pass", detail: "x25519-aes-256-gcm-hkdf-sha256-v2.1" },
  { id: "receipt", status: "run" },
];

it("fills four stages as their checks pass and keeps every check in a log under the name of its stage", () => {
  const { box, feed } = draw();
  feed(STEPS);
  const bar = [...box.querySelectorAll(".h-seal-bar li")].map((li) => [li.getAttribute("data-s"), li.textContent]);
  expect(bar).toEqual([
    ["pass", "网关2"],
    ["skip", "节点0"],
    ["pass", "加密1"],
    ["run", "回执0"],
  ]);
  expect(box.querySelector(".h-seal-t")?.textContent).toBe("正在核对签名回执");
  const log = () => [...box.querySelectorAll(".h-seal-log li")].map((li) => li.getAttribute("data-s"));
  expect(log()).toEqual(["info", "pass", "pass", "info", "skip", "info", "pass", "info", "run"]);
  expect([...box.querySelectorAll(".h-seal-stage")].map((li) => li.textContent)).toEqual([
    "网关 Intel TDX · dstack KMS · Ethereum",
    "节点 Intel TDX · NVIDIA GPU CC",
    "加密 X25519 · AES-256-GCM · HKDF-SHA256",
    "回执 Ed25519 · JCS · SHA-256",
  ]);
  feed([{ id: "receipt", status: "pass" }]);
  expect(box.querySelector(".h-seal-t")?.textContent).toBe("已通过 4 项验证，1 项未检查");
  expect(log()).toEqual(["info", "pass", "pass", "info", "skip", "info", "pass", "info", "pass"]);
});

it("only the stage is announced, not the running clock", () => {
  const { box, feed } = draw();
  feed(STEPS);
  const live = [...box.querySelectorAll("[aria-live]")];
  expect(live.map((e) => e.className)).toEqual(["h-seal-t"]);
  expect(live[0]?.querySelector(".h-seal-time")).toBeNull();
});

it("folded, it is one line that opens to every check, a model node check counted once per node", () => {
  const { box, feed } = draw(true);
  feed(STEPS);
  expect(box.querySelector("details summary")?.textContent).toContain("正在核对签名回执");
  const text = box.textContent ?? "";
  expect(text).toContain("Intel TDX · dstack KMS · Ethereum");
  expect(text).toContain("X25519 · AES-256-GCM");
  expect(text).toContain("1/2 个节点");
});

it("a failed check stops the seal and stays in the log with what came before it", () => {
  const { box, feed } = draw();
  feed([...STEPS.slice(0, 3), { id: "id-2", status: "fail" }]);
  expect(box.querySelector(".h-seal-t")?.textContent).toBe("验证未通过，已停止");
  expect(box.querySelector(".h-seal-mark")?.getAttribute("data-s")).toBe("fail");
  expect([...box.querySelectorAll(".h-seal-log li")].map((li) => li.getAttribute("data-s"))).toEqual(["info", "pass", "pass", "fail"]);
});

it("passes the worker's steps to the caller before the verified answer", async () => {
  const seen: Step[] = [];
  let send: (m: unknown) => void = () => {};
  const client = createAiClient(() => ({
    postMessage(m) {
      const r = m as AiRequest;
      if (r.op !== "complete") return;
      queueMicrotask(() => {
        send({ id: r.id, evt: "step", step: { id: "id-1", status: "pass" } });
        send({ id: r.id, evt: "step", step: { id: "receipt", status: "pass", detail: "5/5" } });
        send({
          id: r.id,
          evt: "done",
          turn: { content: "ok", reasoning: "", toolCalls: [], finish: "stop" },
          receipt: { id: "r", ok: true, checks: [] },
          info: { at: 0, notAfter: 0, composeHash: "", reviewed: true, source: "", gateway: [], pinned: [] },
        });
      });
    },
    terminate() {},
    listen(onData) {
      send = onData;
    },
  }));
  const r = await client.complete("k", { messages: [] }, { onStep: (s) => seen.push(s) });
  expect(r.turn.content).toBe("ok");
  expect(seen.map((s) => s.id)).toEqual(["id-1", "receipt"]);
});

it("a call on a signal that was already stopped is cancelled without reaching the worker", async () => {
  const posted: unknown[] = [];
  const client = createAiClient(() => ({
    postMessage(m) {
      posted.push(m);
    },
    terminate() {},
    listen() {},
  }));
  const ctl = new AbortController();
  ctl.abort();
  await expect(client.complete("k", { messages: [] }, { signal: ctl.signal })).rejects.toMatchObject({ code: "cancelled" });
  expect(posted).toEqual([]);
});

it("a check reported again in a later call joins its own stage instead of starting a new heading at the bottom", () => {
  const { box, feed } = draw();
  feed([...STEPS, { id: "receipt", status: "pass" }, { id: "cached", status: "pass", detail: new Date(0).toISOString() }]);
  expect([...box.querySelectorAll(".h-seal-stage")].map((li) => li.textContent?.split(" ")[0])).toEqual(["网关", "节点", "加密", "回执"]);
  const log = [...box.querySelectorAll(".h-seal-log li")];
  expect(log.at(-1)?.getAttribute("data-s")).toBe("pass");
  expect(log.findIndex((li) => li.textContent?.startsWith("沿用本设备"))).toBeLessThan(
    log.findIndex((li) => li.textContent?.startsWith("节点")),
  );
});

it("once stopped, every row of the log can be read in full", () => {
  const { box, feed } = draw();
  feed([...STEPS.slice(0, 3), { id: "id-2", status: "fail" }]);
  const log = box.querySelector(".h-seal-log");
  expect(log?.hasAttribute("data-stopped")).toBe(true);
  expect(log?.querySelector("li[data-s='pass'] > span")?.getAttribute("title")).toBeTruthy();
});

it("a node that is refused while others pass doesn't make the whole verification look failed", () => {
  const { box, feed } = draw();
  feed([
    { id: "up-0", status: "fail", detail: "session id", node: "n1" },
    { id: "up-0", status: "pass", detail: "verifier", node: "n2" },
  ]);
  expect(box.querySelector('.h-seal-mark[data-s="fail"]')).toBeNull();
  expect(box.textContent).not.toContain("Verification failed");
  feed([{ id: "nodes", status: "fail", detail: "none" }]);
  expect(box.querySelector('.h-seal-mark[data-s="fail"]')).not.toBeNull();
});
