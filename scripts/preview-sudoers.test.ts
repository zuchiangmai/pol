import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sudoers } from "./preview-sudoers.ts";

test("every line the preview's install.sh runs through sudo can be written", () => {
  const install = join(import.meta.dirname, "../deploy/polis.exe.xyz/install.sh");
  const lines = execFileSync("bash", [install, "privileged"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.trim() !== "");
  expect(lines.length).toBeGreaterThan(0);
  expect(() => sudoers("pol-deploy", lines)).not.toThrow();
});

test("the generated policy limits the account to literal command lines", () => {
  const policy = sudoers("pol-deploy", ["nginx", "env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx"]);
  expect(policy).toContain('/usr/sbin/nginx ""');
  expect(policy).toContain("/usr/bin/env DEBIAN_FRONTEND\\=noninteractive apt-get install -y -qq nginx");
  expect(policy).toContain("pol-deploy ALL=(root) NOPASSWD: POL_INSTALL");
  expect(() => sudoers("pol-deploy", ["rm -rf /srv/pol-releases/*"])).toThrow();
  expect(() => sudoers("pol-deploy", ["chown -R x /srv"])).toThrow();
});
