import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const zonesOf = (text: string): string => {
  const start = text.indexOf("map $http_x_forwarded_for");
  const last = text.lastIndexOf("limit_req_zone");
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("\n", last));
};

const wellKnownOf = (text: string): string => {
  const start = text.indexOf("location /.well-known/ {");
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("}", start));
};

const writerResolverOf = (zones: string): ((methodAndUri: string, client: string) => string) => {
  const header = 'map "$request_method $uri" $pol_writer {';
  const start = zones.indexOf(header);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = zones.indexOf("}", start);
  expect(end).toBeGreaterThan(start);
  const body = zones.slice(start + header.length, end);
  const rules: Array<{ readonly regex: RegExp; readonly useClient: boolean }> = [];
  let fallback = "";
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const defaultMatch = /^default\s+"([^"]*)";$/.exec(line);
    if (defaultMatch) {
      fallback = defaultMatch[1] ?? "";
      continue;
    }
    const regexMatch = /^"~([^"]+)"\s+(""|[$]pol_client);$/.exec(line);
    expect(regexMatch, `unexpected $pol_writer map rule: ${line}`).not.toBeNull();
    if (regexMatch?.[1]) {
      rules.push({ regex: new RegExp(regexMatch[1]), useClient: regexMatch[2] === "$pol_client" });
    }
  }
  return (methodAndUri: string, client: string): string => {
    for (const rule of rules) {
      if (rule.regex.test(methodAndUri)) return rule.useClient ? client : "";
    }
    return fallback;
  };
};

test("the preview and polis2 define the zones as production's limits.conf does, and every host location applies them", () => {
  const production = zonesOf(read("deploy/zuchiangmai.com/limits.conf"));
  expect(production).toContain("limit_req_zone $pol_writer zone=pol_write:10m rate=50r/s;");
  expect(production).toContain("limit_req_zone $pol_relay zone=pol_relay:10m rate=20r/s;");
  for (const path of ["deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"]) {
    const text = read(path);
    expect(zonesOf(text)).toBe(production);
    expect(text.indexOf("limit_req_zone")).toBeLessThan(text.indexOf("server {"));
  }
  for (const path of ["deploy/zuchiangmai.com/locations.inc", "deploy/polis.exe.xyz/nginx.conf", "deploy/polis2.exe.xyz/nginx.conf"]) {
    const text = read(path);
    const location = wellKnownOf(text);
    expect(location).toContain("limit_req zone=pol_write burst=400 nodelay;");
    expect(location).toContain("limit_req zone=pol_relay burst=100 nodelay;");
    expect(location).toContain("proxy_buffering off;");

    const raslStart = text.indexOf("location /.well-known/rasl/ {");
    expect(raslStart, path).toBeGreaterThanOrEqual(0);
    const raslLocation = text.slice(raslStart, text.indexOf("}", raslStart));
    expect(raslLocation, path).toContain("proxy_buffering on;");
    expect(raslLocation, path).toContain("limit_req zone=pol_write burst=400 nodelay;");
    expect(raslLocation, path).toContain("limit_req zone=pol_relay burst=100 nodelay;");
  }

  const resolveWriter = writerResolverOf(production);
  const ip = "203.0.113.42";
  for (const query of [
    "state",
    "list",
    "get",
    "queue",
    "quota",
    "overview",
    "describe",
    "status",
    "replies",
    "threads-list",
    "threads-get",
    "threads-subscribe",
    "bots-list",
    "bots-get",
    "skills-list",
    "memory-list",
    "artifacts-list",
    "artifacts-get",
    "artifacts-content",
    "routines-list",
    "devices-pending",
    "devices-grants",
    "settings-get",
  ]) {
    expect(resolveWriter(`POST /.well-known/zu-svc/demos/${query}`, ip), query).toBe("");
    expect(resolveWriter(`POST /.well-known/zu-svc/x/${query}`, ip), query).toBe("");
  }
  for (const polRead of [
    "POST /.well-known/pol-demos/threads/list",
    "POST /.well-known/pol-demos/threads/get",
    "POST /.well-known/pol-demos/threads/entries",
    "POST /.well-known/pol-demos/threads/subscribe",
    "POST /.well-known/pol-demos/bots/list",
    "POST /.well-known/pol-demos/bots/get",
    "POST /.well-known/pol-demos/skills/list",
    "POST /.well-known/pol-demos/memory/list",
    "POST /.well-known/pol-demos/artifacts/list",
    "POST /.well-known/pol-demos/artifacts/get",
    "POST /.well-known/pol-demos/artifacts/content",
    "POST /.well-known/pol-demos/routines/list",
    "POST /.well-known/pol-demos/devices/pending",
    "POST /.well-known/pol-demos/devices/grants",
    "GET /.well-known/pol-demos/threads/thr_1/events",
  ]) {
    expect(resolveWriter(polRead, ip), polRead).toBe("");
  }
  expect(resolveWriter("POST /.well-known/zu-diff", ip)).toBe("");
  expect(resolveWriter("GET /.well-known/zu-recs", ip)).toBe("");

  for (const writeReq of [
    "POST /.well-known/zu-recs",
    "PUT /.well-known/zu-blob/bafkreiaaa",
    "POST /.well-known/zu-svc/demos/threads-send",
    "POST /.well-known/zu-svc/demos/threads-create",
    "POST /.well-known/zu-svc/demos/threads-stop",
    "POST /.well-known/zu-svc/demos/threads-answer",
    "POST /.well-known/zu-svc/demos/threads-members",
    "POST /.well-known/zu-svc/demos/bots-save",
    "POST /.well-known/zu-svc/demos/artifacts-upload",
    "POST /.well-known/zu-svc/demos/devices-submit",
    "POST /.well-known/zu-svc/demos/devices-revoke",
    "POST /.well-known/zu-svc/demos/settings-save",
    "POST /.well-known/pol-demos/threads/send",
    "POST /.well-known/pol-demos/artifacts/upload",
    "POST /.well-known/pol-demos/devices/submit",
    "POST /.well-known/zu-svc/x/publish",
    "POST /.well-known/zu-svc/x/reply",
    "POST /.well-known/zu-svc/demos/threads-get/nested",
  ]) {
    expect(resolveWriter(writeReq, ip), writeReq).toBe(ip);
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
