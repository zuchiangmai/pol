// An app in its compartment calls a city service: through the compartment
// loader and the facade, the device's service table and its link to the host,
// to the host's real zu-svc handler. A service for residents gets a statement
// signed by the person's key, a new one for each call (specs/auth.md); the app
// never sees it. Offline, or with nobody signed in, the call fails with a word
// the app can show.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadInCompartment, SandboxError } from "@pol/boot/sandbox";
import { createHandler, type Provider, type Services, Storage, SvcRegistry, staticKeys } from "@pol/host";
import { type Description, readAuthorization } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HostLink, KeyService, LinkService, ServiceError, ServiceTable } from "../src/index.ts";
import { ALICE, alice, CITY, LINK } from "./rig.ts";

const ORIGIN = LINK.origin;

const description: Description = {
  $type: "svc",
  v: 1,
  name: "note",
  calls: {
    tidy: {
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text", "who"], fields: { text: { type: "string" }, who: { type: "string" } } },
    },
  },
};

/** Who the host lets call `note`: residents (ALICE), or, when `open`, anyone. */
let open: boolean;
const note: Provider = {
  description,
  allows: (asker) => open || asker === ALICE,
  async call(_call, input, ctx) {
    return { text: `· ${input.text}`, who: ctx.asker ?? "nobody" };
  },
};

let dir: string;
let services: Services;
let host: Context;
let device: Context;
let up: boolean;
/** The Authorization header of each zu-svc request that reached the host. */
let seen: (string | null)[];

beforeEach(async () => {
  open = false;
  up = true;
  seen = [];
  dir = mkdtempSync(join(tmpdir(), "pol-svc-call-"));
  host = new Context();
  await host.plugin(SvcRegistry);
  services = host.svc.services;
  services.load(CITY, note);
  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({ [ALICE]: [alice.pub] }), services });

  device = new Context();
  device.on("link/fetch", (request) => {
    if (!up) return Promise.reject(new TypeError("fetch failed"));
    if (new URL(request.url).pathname.startsWith("/.well-known/zu-svc")) seen.push(request.headers.get("authorization"));
    return handler(request);
  });
  await device.plugin(KeyService, { sensitive: [] });
  await device.plugin(LinkService, LINK);
  await device.plugin(ServiceTable);
  await device.plugin(HostLink, { origin: ORIGIN, city: CITY });
});

afterEach(async () => {
  await device.fiber.dispose();
  await host.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
});

/** An app bundle, as the workshop gives one: script text that evaluates to (require) => exports. */
function bundle(inject: string, apply: string): string {
  return `(require) => { const out = require("test-out"); return { inject: ${inject}, apply(ctx) { ${apply} } }; }`;
}

/** Loads a bundle in its compartment; what it hands to `out` (a module shared with it, as the UI kit is) comes back here. */
async function run(name: string, source: string): Promise<unknown[]> {
  const results: unknown[] = [];
  const plugin = loadInCompartment(name, source, { shared: { "test-out": (value: unknown) => results.push(value) } });
  await device.plugin(plugin);
  return results;
}

const signedIn = async (): Promise<void> => {
  device.keys.load({ did: ALICE, signer: alice });
  await vi.waitFor(() => expect(device.host.names).toEqual(["note"]));
  await device.services.settled();
};

test("an app that injects svc.note calls it from its compartment; the host knows it is the person", async () => {
  await signedIn();
  const app = await run(
    "minutes",
    bundle(
      '["svc.note"]',
      `const svc = ctx["svc.note"];
       svc.call("tidy", { text: "hi" }).then(out, (e) => out(String(e)));
       try { svc.description; } catch (e) { out(e.name + ": " + e.message); }`,
    ),
  );
  await vi.waitFor(() => expect(app).toHaveLength(2));
  expect(app).toContainEqual({ text: "· hi", who: ALICE });
  // The bridge shows the app `call` and nothing else of itself.
  expect(app).toContainEqual("SandboxError: service svc.note does not offer description to apps");
});

test("a resident-only service is listed and answers only with the statement; each call signs a new one", async () => {
  // Nobody is known yet: the city lists nothing for an anonymous asker.
  await device.host.refresh();
  expect(device.host.names).toEqual([]);
  await signedIn();

  seen = [];
  const bridge = device.get("svc.note");
  await expect(bridge.call("tidy", { text: "a" })).resolves.toMatchObject({ who: ALICE });
  // A statement is for one request: the host would refuse the same one again, so the second call needs its own.
  await expect(bridge.call("tidy", { text: "b" })).resolves.toMatchObject({ who: ALICE });
  const statements = seen.map((header) => readAuthorization(header));
  expect(statements).toHaveLength(2);
  for (const s of statements) expect(s).toMatchObject({ by: ALICE, aud: ORIGIN, pub: alice.pub });
  expect(statements[0]?.nonce).not.toEqual(statements[1]?.nonce);
  // Signing a statement is no record and asks nothing: the log of signatures stays empty.
  expect(device.keys.signed()).toEqual([]);
});

test("with nobody signed in, a service that wants to know who asks fails with auth", async () => {
  // Listed for anyone at first, then the city keeps it for residents.
  open = true;
  await device.host.refresh();
  await device.services.settled();
  open = false;
  const err = await device
    .get("svc.note")
    .call("tidy", { text: "a" })
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ServiceError);
  expect(err).toMatchObject({ word: "auth", err: "auth", step: "you", status: 401, message: "要先登录。", service: "note", call: "tidy" });
  expect(seen.at(-1)).toBeNull();
});

test("offline, a call fails at once with offline; when the host is back the call goes through", async () => {
  await signedIn();
  const bridge = device.get("svc.note");
  up = false;
  const first = await bridge.call("tidy", { text: "a" }).catch((e: unknown) => e);
  expect(first).toMatchObject({ word: "offline", step: "wait", message: "没有联网。" });
  await vi.waitFor(() => expect(device.link.state).toBe("down"));
  const second = await bridge.call("tidy", { text: "a" }).catch((e: unknown) => e);
  expect(second).toMatchObject({ word: "offline", detail: expect.stringMatching(/cannot be reached now/) });

  up = true;
  await vi.waitFor(() => expect(device.link.state).toBe("up"));
  await expect(bridge.call("tidy", { text: "b" })).resolves.toMatchObject({ who: ALICE });
});

test("an app that did not inject the service cannot reach it", async () => {
  await signedIn();
  const app = await run("other", bundle("[]", `try { ctx["svc.note"]; out("reached"); } catch (e) { out(e.name + ": " + e.message); }`));
  expect(app).toEqual([`${SandboxError.name}: other did not inject svc.note`]);
});

test("an app that can do without the service starts without it, and finds it once the city has it", async () => {
  const app = await run(
    "archive",
    bundle(
      '{ required: [], optional: ["svc.note"] }',
      `out(ctx["svc.note"] === undefined ? "not here" : "here");
       out(() => ctx["svc.note"].call("tidy", { text: "c" }).then(out));`,
    ),
  );
  expect(app[0]).toBe("not here");
  await signedIn();
  // Not restarted: the app reads the service when it needs it, and now it is there.
  expect(app).toHaveLength(2);
  await (app[1] as () => Promise<void>)();
  expect(app[2]).toEqual({ text: "· c", who: ALICE });
});
