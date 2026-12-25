import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { ClientBundleRegistration } from "@deepseek-ai/dsh-client-modules/client";
import { parsePluginDescriptor, WEB_PLATFORM_ABI } from "@pol/contract/market";
import { expect, test } from "vitest";
import { WEB_PLATFORM_SPECIFIERS } from "../platform-abi.ts";
import { buildPlugins, buildSinglePlugin } from "../plugin-build.ts";

test("Events factories register without running business code or producing CSS", async () => {
  const out = await mkdtemp(join(tmpdir(), "events-plugin-"));
  try {
    const { entries, external, modules } = await buildPlugins(out, ["events"]);
    expect(Object.keys(entries)).toEqual(["@pol-market/events", "@pol-view/events"]);
    for (const [id, url] of Object.entries(entries)) {
      const registrations: ClientBundleRegistration[] = [];
      const script = await readFile(join(out, url), "utf8");
      runInNewContext(script, { window: { __ModuleLoader__: { load: (item: ClientBundleRegistration) => registrations.push(item) } } });
      const registration = registrations.find((entry) => entry.id === id && !entry.chunk);
      expect(registration?.factory).toBeTypeOf("function");
      expect(modules[id]?.[0]).toBe(url);
      expect(external[id]).toContain("@pol/app-kit");
      if (id === "@pol-view/events") {
        expect(external[id]).toContain("@pol/qr");
        expect(registration?.meta).toBeTypeOf("function");
        expect(script).not.toMatch(/import\([`'"]@pol\//);
      }
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 60_000);

test("dsh carries static registrations and emits only deferred chunks as separate scripts", async () => {
  const out = await mkdtemp(join(tmpdir(), "echo-plugin-"));
  try {
    const { entries, external, lazy, modules } = await buildPlugins(out, ["echo"]);
    const id = "@pol-view/echo";
    const scripts = modules[id] ?? [];
    expect(scripts[0]).toBe(entries[id]);
    expect(scripts.slice(1)).toEqual(lazy);
    expect(lazy.length).toBeGreaterThan(0);
    const registrations: ClientBundleRegistration[] = [];
    const chunks = new Set<string>();
    for (const [index, url] of scripts.entries()) {
      const script = await readFile(join(out, url), "utf8");
      runInNewContext(script, { window: { __ModuleLoader__: { load: (item: ClientBundleRegistration) => registrations.push(item) } } });
      for (const registration of registrations) if (registration.chunk) chunks.add(`./${registration.chunk}`);
      if (!index) {
        const entry = registrations.find((registration) => !registration.chunk);
        for (const dep of entry?.deps ?? []) expect(chunks.has(dep)).toBe(true);
        expect(script).toContain(".async(");
        expect(script).not.toMatch(/import\([`'"]\.\//);
      }
    }
    for (const registration of registrations) {
      for (const dep of registration.deps ?? []) expect(chunks.has(dep)).toBe(true);
    }
    expect(external[id]?.every((spec) => !spec.startsWith("client."))).toBe(true);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 60_000);

test("WEB_PLATFORM_SPECIFIERS derives browser-safe base, kit, and DSH/React specifiers", () => {
  for (const required of [
    "@pol/zu",
    "@pol/zu/blind",
    "@pol/contract",
    "@pol/contract/app",
    "@pol/contract/svc/agent",
    "@pol/app-kit",
    "@pol/app-kit/source",
    "@pol/health-kit/account",
    "@pol/locale/words",
    "@pol/qr",
    "@pol/svc-kit/catalog",
    "@pol/ui",
    "@pol/ui/helpers",
    "@pol/ui-kit/button",
    "@pol/ui-kit/pdf-worker",
    "cordis",
    "@deepseek-ai/cordis",
    "react",
    "react/jsx-runtime",
    "react-dom",
    "react-dom/client",
    "zod",
    "@tanstack/react-virtual",
    "@deepseek-ai/dsh-client-store",
    "@deepseek-ai/dsh-client-ui-slots",
  ]) {
    expect(WEB_PLATFORM_SPECIFIERS.has(required), required).toBe(true);
  }
  for (const forbidden of [
    "@pol/app-kit/testing",
    "@pol/ui/testing",
    "@pol/ui/renderer",
    "@pol/ui-kit/button.css",
    "@pol/ui-kit/pdf.worker",
    "@pol/qr/qr.css",
    "@pol/svc-kit",
    "@pol/svc-kit/archive-materials",
    "@pol/device",
    "@pol/ui-city",
  ]) {
    expect(WEB_PLATFORM_SPECIFIERS.has(forbidden), forbidden).toBe(false);
  }
});

test("buildSinglePlugin emits a verified PluginDescriptor, per-plugin JSON, and gzip siblings", async () => {
  const out = await mkdtemp(join(tmpdir(), "clock-single-plugin-"));
  try {
    const descriptor = await buildSinglePlugin("clock", out, { compress: true });
    expect(descriptor.abi).toBe(WEB_PLATFORM_ABI);
    expect(descriptor.name).toBe("clock");
    expect(parsePluginDescriptor(descriptor)).toEqual(descriptor);
    const written = JSON.parse(await readFile(join(out, "plugins/entries/clock.json"), "utf8"));
    expect(parsePluginDescriptor(written)).toEqual(descriptor);
    for (const [assetPath, info] of Object.entries(descriptor.files)) {
      const body = await readFile(join(out, assetPath.slice(1)));
      expect(body.byteLength).toBe(info.bytes);
      expect(`sha256-${createHash("sha256").update(body).digest("base64")}`).toBe(info.integrity);
    }
    const modelEntry = descriptor.entries["@pol-market/clock"];
    expect(modelEntry).toBeDefined();
    expect(existsSync(join(out, `${modelEntry?.slice(1)}.gz`))).toBe(true);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}, 60_000);

test("ABI purity gate rejects plugins importing non-ABI @pol/* specifiers", async () => {
  const root = await mkdtemp(join(tmpdir(), "abi-purity-market-"));
  const out = await mkdtemp(join(tmpdir(), "abi-purity-out-"));
  try {
    const badDir = join(root, "badapp");
    await mkdir(join(badDir, "src", "client"), { recursive: true });
    await writeFile(
      join(badDir, "package.json"),
      JSON.stringify({
        name: "@pol-market/badapp",
        version: "0.1.0",
        type: "module",
        exports: { ".": "./src/index.ts", "./client": "./src/client/index.ts" },
        pol: { name: "badapp", title: "Bad", summary: "Bad", category: "工具", icon: "a-sheet", color: "blue" },
      }),
    );
    await writeFile(
      join(badDir, "src", "index.ts"),
      'import { device } from "@pol/device";\nexport const name = "badapp";\nexport const grants = {};\nexport function apply() { return device; }\n',
    );
    await writeFile(join(badDir, "src", "client", "index.ts"), 'export const name = "badapp-ui";\nexport function apply() {}\n');
    await expect(buildSinglePlugin("badapp", out, { marketDir: root })).rejects.toThrow(/@pol\/device/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  }
}, 60_000);
