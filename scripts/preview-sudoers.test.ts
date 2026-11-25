import { expect, test } from "vitest";
import { sudoers } from "./preview-sudoers.ts";

test("the generated policy limits the account to literal command lines", () => {
  const policy = sudoers("pol-deploy", ["nginx", "env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx"]);
  expect(policy).toContain('/usr/sbin/nginx ""');
  expect(policy).toContain("/usr/bin/env DEBIAN_FRONTEND\\=noninteractive apt-get install -y -qq nginx");
  expect(policy).toContain("pol-deploy ALL=(root) NOPASSWD: POL_INSTALL");
  expect(() => sudoers("pol-deploy", ["rm -rf /srv/pol-releases/*"])).toThrow();
  expect(() => sudoers("pol-deploy", ["chown -R x /srv"])).toThrow();
});
