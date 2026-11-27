// Every machine that serves a host limits the same requests the same way (deploy/zuchiangmai.com/limits.conf): the
// zones and the maps that name who asks are one text, and each server's /.well-known/ location applies both zones.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** The maps and zones: from the first `map` to the last `limit_req_zone` line. */
const zonesOf = (text: string): string => {
  const start = text.indexOf("map $http_x_forwarded_for");
  const last = text.lastIndexOf("limit_req_zone");
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("\n", last));
};

/** The body of the `location /.well-known/ {` block. */
const wellKnownOf = (text: string): string => {
  const start = text.indexOf("location /.well-known/ {");
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("}", start));
};

test("the preview and polis2 define the zones as production's limits.conf does, and every host location applies them", () => {
  const production = zonesOf(read("deploy/zuchiangmai.com/limits.conf"));
  expect(production).toContain("zone=pol_write");
  expect(production).toContain("zone=pol_relay");
  for (const path of ["deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"]) {
    const text = read(path);
    expect(zonesOf(text)).toBe(production);
    // In the http context, before the server.
    expect(text.indexOf("limit_req_zone")).toBeLessThan(text.indexOf("server {"));
  }
  for (const path of ["deploy/zuchiangmai.com/locations.inc", "deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"]) {
    const location = wellKnownOf(read(path));
    expect(location).toMatch(/limit_req zone=pol_write burst=\d+ nodelay;/);
    expect(location).toMatch(/limit_req zone=pol_relay burst=\d+ nodelay;/);
  }
});

test("production defines the zones once for both of its servers, and puts them in place before nginx reads either", () => {
  for (const path of [
    "deploy/zuchiangmai.com/nginx.conf",
    "deploy/zuchiangmai.com/nginx-smoke.conf",
    "deploy/zuchiangmai.com/locations.inc",
  ]) {
    expect(read(path)).not.toContain("limit_req_zone");
  }
  const deploy = read("deploy/zuchiangmai.com/deploy.sh");
  const smoke = deploy.slice(deploy.indexOf("smoke check of $sha on the side port"));
  expect(smoke.indexOf("conf.d/pol-limits.conf")).toBeGreaterThan(0);
  expect(smoke.indexOf("conf.d/pol-limits.conf")).toBeLessThan(smoke.indexOf("\nsudo nginx -t\n"));
  const live = deploy.slice(deploy.indexOf('switch to $sha" <<'));
  expect(live.indexOf("conf.d/pol-limits.conf")).toBeGreaterThan(0);
  expect(live.indexOf("conf.d/pol-limits.conf")).toBeLessThan(live.indexOf("\nsudo nginx -t\n"));
});
