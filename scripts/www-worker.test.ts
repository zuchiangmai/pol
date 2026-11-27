// www.<site> retires the V0.2 worker a browser kept there (issue #108): nginx answers /sw.js at www itself, with
// deploy/zuchiangmai.com/www-sw.js, and sends every other path to the site; the worker removes itself and reloads.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const DIR = join(ROOT, "deploy/zuchiangmai.com");

test("www has its own server: /sw.js is the worker file, answered not redirected; the rest goes to the same path", () => {
  const conf = readFileSync(join(DIR, "handles.conf"), "utf8");
  const www = conf.slice(conf.indexOf("server_name www.__DOMAIN__;"));
  expect(www).not.toBe(conf);
  const sw = /location = \/sw\.js \{([\s\S]*?)\n {4}\}/.exec(www)?.[1] ?? "";
  expect(sw).toContain("alias /srv/pol/deploy/zuchiangmai.com/www-sw.js;");
  expect(sw).toContain("default_type application/javascript;");
  expect(sw).not.toMatch(/return/);
  expect(www).toContain("return 301 https://__DOMAIN__$request_uri;");
  // The handles' pattern still sends a name to its page.
  expect(conf).toContain("return 302 https://__DOMAIN__/@$pol_name;");
});

test("the worker drops V0.2's release caches only, takes the pages, removes itself, then loads each page again", async () => {
  const steps: string[] = [];
  const handlers = new Map<string, (event: { waitUntil: (p: Promise<unknown>) => void }) => void>();
  const kept = ["sibian-0.2.41", "versions-v1", "media-v1", "pol-page-v1"];
  let work: Promise<unknown> = Promise.resolve();
  const self = {
    addEventListener: (type: string, fn: (event: { waitUntil: (p: Promise<unknown>) => void }) => void) => {
      handlers.set(type, fn);
    },
    skipWaiting: () => {
      steps.push("skipWaiting");
    },
    clients: {
      claim: async () => {
        steps.push("claim");
      },
      matchAll: async () =>
        ["https://www.example.com/kiln", "https://www.example.com/events"].map((url) => ({
          url,
          navigate: async (to: string) => {
            steps.push(`navigate ${to}`);
          },
        })),
    },
    registration: {
      unregister: async () => {
        steps.push("unregister");
        return true;
      },
    },
  };
  const caches = {
    keys: async () => [...kept],
    delete: async (name: string) => {
      steps.push(`delete ${name}`);
      return true;
    },
  };
  runInNewContext(readFileSync(join(DIR, "www-sw.js"), "utf8"), { self, caches, Promise });
  const fire = (type: string): Promise<unknown> => {
    handlers.get(type)?.({
      waitUntil: (p) => {
        work = p;
      },
    });
    return work;
  };
  await fire("install");
  await fire("activate");
  expect(steps).toEqual([
    "skipWaiting",
    "delete sibian-0.2.41",
    "delete versions-v1",
    "claim",
    "unregister",
    "navigate https://www.example.com/kiln",
    "navigate https://www.example.com/events",
  ]);
});
