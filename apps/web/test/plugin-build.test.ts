import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { ClientBundleRegistration } from "@deepseek-ai/dsh-client-modules/client";
import { expect, test } from "vitest";
import { buildPlugins } from "../plugin-build.ts";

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
