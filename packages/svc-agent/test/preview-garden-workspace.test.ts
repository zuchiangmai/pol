import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import * as preview from "../src/preview-codex.ts";
import { exeDevSandbox } from "../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

test.each(["done", "failed"])("a preview Garden turn protects its portrait while waiting and releases the VM when %s", async (state) => {
  const city = "did:zu:cccccccccccccccccccccccc";
  const owner = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const bot = "self-garden-a";
  const portrait = "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
  const root = mkdtempSync(join(tmpdir(), "garden-workspace-"));
  const store = new AgentStore(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    baseVm: "base",
    image: "exeuntu",
    egress: "none",
    sessionPauseTtlMs: 60_000,
    fetcher: (url, init) =>
      String(init?.body).startsWith("pause ") ? Promise.resolve(new Response("pause failed", { status: 503 })) : vm.fetcher(url, init),
  });
  const config = Config({});
  const observed: string[] = [];
  const route = vi.spyOn(preview, "previewCodex").mockReturnValue({
    owner,
    bots: [bot],
    socket: 123,
    model: "gpt-6.3-astra",
    provider: "Codex",
    async complete() {
      if (!vm.createdVms.length)
        return {
          model: preview.previewResponseModel,
          tokens: 10,
          cut: false,
          text: "",
          calls: [{ id: "inspect", type: "function", function: { name: "ls", arguments: "{}" } }],
        };
      const dirs = vm.vmDirs.get(vm.createdVms[0] ?? "");
      if (!dirs) throw Error("No staged workspace");
      const path = join(dirs.workspace, "bots", bot, "inputs", "portrait.webp");
      observed.push(readFileSync(path, "base64"));
      await vi.advanceTimersByTimeAsync(61_000);
      observed.push(existsSync(path) ? readFileSync(path, "base64") : "missing");
      if (state === "failed") throw Error("Model unavailable");
      return { model: preview.previewResponseModel, tokens: 20, cut: false, text: "Portrait confirmed." };
    },
  });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const { runner, gate } = agentProvider({
    config,
    city,
    store,
    meter: memoryQuota().register(agentMeter(config)).meter,
    keys: new KeyState(undefined),
    hub: new CityServiceHub({ root, city, env: {} }),
    getCitySite: () => "https://polis.exe.xyz",
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    tools: new ToolRegistry(createBuiltinTools({ getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    completer: { provider: "Mock", model: "mock", chat: async () => Promise.reject(Error("Unexpected fallback")) },
    is: () => true,
  });
  vm.attach(gate);
  try {
    const { job } = runner.start(owner, {
      bot,
      ask: "Check the portrait for a personal site.",
      attachments: [{ name: "portrait.webp", mime: "image/webp", base64: portrait }],
      role: "general",
      continueBot: true,
      uses: ["blobs", "vision"],
      plugins: ["garden"],
    });
    await runner.drain();
    expect(observed).toEqual([portrait, portrait]);
    expect(store.getJob(job)?.state).toBe(state);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(vm.removedVms).toEqual(vm.createdVms);
  } finally {
    route.mockRestore();
    runner.dispose();
    await sandbox.dispose?.();
    vi.useRealTimers();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
