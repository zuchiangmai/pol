import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CityServiceHub, cityKeys } from "../src/index.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

const city = "did:zu:testcity";
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-model-keys-"));
});

afterEach(() => {
  vi.clearAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test("a routing decision reads one city credential file and the next decision sees external changes", () => {
  const env: NodeJS.ProcessEnv = {};
  const hub = new CityServiceHub({ root, city, env });
  const external = cityKeys(root, city);
  function decide<T>(action: () => T) {
    const read = vi.mocked(readFileSync);
    read.mockClear();
    const result = action();
    expect(read.mock.calls.filter(([file]) => String(file).includes("svc-keys")).length).toBe(1);
    return result;
  }
  expect(decide(() => hub.aiChain())).toEqual([]);
  external.write("echo.ai", "legacy");
  expect(decide(() => hub.aiChain())[0]?.provider).toBe("deepseek");
  env.DEEPSEEK_API_KEY = "host";
  external.write("ai", "primary");
  expect(decide(() => hub.keyOf("deepseek"))).toBe("primary");
  decide(() => hub.capabilityProfile("assistant"));
  external.write("ai", undefined);
  expect(decide(() => hub.keyOf("deepseek"))).toBe("legacy");
  external.write("echo.ai", undefined);
  expect(decide(() => hub.keyOf("deepseek"))).toBe("host");
  delete env.DEEPSEEK_API_KEY;
  expect(decide(() => hub.aiChain())).toEqual([]);
});

test("a custom credential reader is consulted once per field per decision without retaining a revoked value", () => {
  let reads = 0;
  const store = new Map([["ai", "configured"]]);
  const hub = new CityServiceHub({
    root,
    city,
    env: {},
    keyStore: {
      read(name) {
        if (name === "ai") reads++;
        return store.get(name);
      },
      write(name, value) {
        if (value) store.set(name, value);
        else store.delete(name);
      },
    },
  });
  reads = 0;
  expect(hub.aiChain()[0]?.provider).toBe("deepseek");
  expect(reads).toBe(1);
  store.clear();
  expect(hub.aiChain()).toEqual([]);
  expect(reads).toBe(2);
});
